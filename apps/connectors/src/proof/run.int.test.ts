import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { afterEach, expect, it } from "vitest";
import { ACME_DRIVE } from "../testing/fake-drive.ts";
import { ACME, NOTION_VERSION } from "../testing/fake-notion.ts";
import { type FakeSide, startFakeSide } from "./fake-side.ts";
import { createNotionWriter } from "./notion-writer.ts";
import { renderReport } from "./report.ts";
import { type ProofResult, runProof } from "./run.ts";
import { Secrets } from "./secrets.ts";

// #260: the proof run against fakes on both sides, which is how the command itself is proven: the real side is a second
// set of fakes, made to differ where a test needs it.

const RUN = { runId: "0199e5c2", poll: { attempts: 1, waitMs: 0 } };

let sides: FakeSide[] = [];
let servers: Server[] = [];

afterEach(async () => {
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
  for (const side of sides) await side.close();
  sides = [];
  servers = [];
});

async function fakeSide(): Promise<FakeSide> {
  const side = await startFakeSide();
  sides.push(side);
  return side;
}

/** A service in front of `target` that adds `request_id` to every JSON answer, as a real service could. */
async function addingRequestId(target: string): Promise<string> {
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const answer = await fetch(`${target}${request.url ?? ""}`, {
      method: request.method ?? "GET",
      headers: Object.fromEntries(
        Object.entries(request.headers).flatMap(([name, value]) =>
          typeof value === "string" && !["host", "connection", "content-length"].includes(name) ? [[name, value]] : [],
        ),
      ),
      ...(chunks.length === 0 ? {} : { body: Buffer.concat(chunks) }),
    });
    const json: unknown = await answer.json();
    const body = { ...(typeof json === "object" && json !== null ? json : {}), request_id: "a request's id" };
    response.writeHead(answer.status, { "content-type": "application/json" }).end(JSON.stringify(body));
  });
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("not listening on a TCP port");
  return `http://127.0.0.1:${address.port}`;
}

/** A service in front of `target` that cuts every answer to a page after its headers, as a dropped connection does. */
async function cuttingPages(target: string): Promise<string> {
  const server = createServer(async (request, response) => {
    if (request.url?.startsWith("/v1/pages/")) {
      response.writeHead(200, { "content-type": "application/json", "content-length": "100" });
      response.write('{"object":', () => response.destroy());
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const answer = await fetch(`${target}${request.url ?? ""}`, {
      method: request.method ?? "GET",
      headers: Object.fromEntries(
        Object.entries(request.headers).flatMap(([name, value]) =>
          typeof value === "string" && !["host", "connection", "content-length"].includes(name) ? [[name, value]] : [],
        ),
      ),
      ...(chunks.length === 0 ? {} : { body: Buffer.concat(chunks) }),
    });
    const type = answer.headers.get("content-type");
    response.writeHead(answer.status, type === null ? {} : { "content-type": type });
    response.end(Buffer.from(await answer.arrayBuffer()));
  });
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("not listening on a TCP port");
  return `http://127.0.0.1:${address.port}`;
}

/** A service in front of `target` that answers a refused token with 403 instead of 401, as a service could. */
async function refusingWith403(target: string): Promise<string> {
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const answer = await fetch(`${target}${request.url ?? ""}`, {
      method: request.method ?? "GET",
      headers: Object.fromEntries(
        Object.entries(request.headers).flatMap(([name, value]) =>
          typeof value === "string" && !["host", "connection", "content-length"].includes(name) ? [[name, value]] : [],
        ),
      ),
      ...(chunks.length === 0 ? {} : { body: Buffer.concat(chunks) }),
    });
    const type = answer.headers.get("content-type");
    response.writeHead(answer.status === 401 ? 403 : answer.status, type === null ? {} : { "content-type": type });
    response.end(Buffer.from(await answer.arrayBuffer()));
  });
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("not listening on a TCP port");
  return `http://127.0.0.1:${address.port}`;
}

const failed = (result: ProofResult) =>
  result.sources.flatMap((source) => source.checks.filter((check) => !check.ok).map((check) => check.name));

// fails if: the proof does not pass when the real services answer and behave as the fakes, with the four operations of
// both sources and the renewal of Google's token
it("passes when the real services answer as the fakes", async () => {
  const result = await runProof({ ...RUN, real: (await fakeSide()).side, recorded: (await fakeSide()).side });

  expect(failed(result)).toEqual([]);
  expect(result.ok).toBe(true);
  expect(result.sources.map((source) => source.name)).toEqual(["Google token", "Notion", "Google Drive"]);
  expect(result.sources.map((source) => [...new Set(source.checks.map((check) => check.step))])).toEqual([
    ["renewal"],
    ["load", "edit", "create", "delete"],
    ["load", "edit", "create", "delete"],
  ]);
  expect(result.sources.every((source) => source.comparison.ok && source.comparison.onlyReal.length === 0)).toBe(true);
});

// fails if: a field only the real service answers passes, or is not told by its route and path
it("a field only the real service answers fails the proof, by route and path", async () => {
  const real = await fakeSide();
  const result = await runProof({
    ...RUN,
    real: { ...real.side, notion: { ...real.side.notion, url: await addingRequestId(real.notion.url) } },
    recorded: (await fakeSide()).side,
  });

  const notion = result.sources.find((source) => source.name === "Notion");
  expect(result.ok).toBe(false);
  expect(failed(result)).toEqual([]);
  expect(notion?.comparison.ok).toBe(false);
  expect(notion?.comparison.routes.find((route) => route.route === "GET /v1/pages/:id 200")?.onlyReal).toEqual([
    "request_id: string",
  ]);
});

// fails if: the proof passes when the real service does not show a change the writer made
it("a change the real service does not show fails its check", async () => {
  const real = await fakeSide();
  const writer = { ...real.side.notion.writer, trash: () => Promise.resolve() };
  const result = await runProof({
    ...RUN,
    real: { ...real.side, notion: { ...real.side.notion, writer } },
    recorded: (await fakeSide()).side,
  });

  expect(result.ok).toBe(false);
  expect(failed(result)).toEqual([
    "the trashed page is not read",
    "the trashed row is not read",
    "the trashed row leaves its database",
  ]);
});

// fails if: the proof passes when a Drive file is still read after the writer trashed or deleted it
it("a Drive file still read after its deletion fails its checks", async () => {
  const real = await fakeSide();
  const writer = { ...real.side.google.writer, trash: () => Promise.resolve(), remove: () => Promise.resolve() };
  const result = await runProof({
    ...RUN,
    real: { ...real.side, google: { ...real.side.google, writer } },
    recorded: (await fakeSide()).side,
  });

  expect(result.ok).toBe(false);
  expect(failed(result)).toEqual([
    "the trashed file is not read",
    "the deleted file is not read",
    "the changes tell the trashed file in the trash",
    "the changes tell the deleted file removed",
  ]);
});

// fails if: an answer cut after its headers, once the test content is written, ends the run before the writers take
// the content away
it("an answer cut after its headers fails its check, and the writers still take the test content away", async () => {
  const real = await fakeSide();
  const tornDown: string[] = [];
  const notionWriter = { ...real.side.notion.writer, tearDown: async () => void tornDown.push("notion") };
  const driveWriter = { ...real.side.google.writer, tearDown: async () => void tornDown.push("drive") };
  const result = await runProof({
    ...RUN,
    real: {
      ...real.side,
      notion: { ...real.side.notion, url: await cuttingPages(real.notion.url), writer: notionWriter },
      google: { ...real.side.google, writer: driveWriter },
    },
    recorded: (await fakeSide()).side,
  });

  expect(result.ok).toBe(false);
  expect(failed(result)).toContain("the edited page is read with its new text");
  expect(tornDown).toEqual(["notion", "drive"]);
});

// fails if: a refresh token Google refuses lets the proof go on with Drive, or passes
it("a refresh token Google refuses fails the renewal, and Drive is not read", async () => {
  const real = await fakeSide();
  const result = await runProof({
    ...RUN,
    real: { ...real.side, google: { ...real.side.google, refreshToken: "a refresh token Google does not take" } },
    recorded: (await fakeSide()).side,
  });

  const drive = result.sources.find((source) => source.name === "Google Drive");
  expect(result.ok).toBe(false);
  expect(failed(result)).toEqual(["Google renews the access token", "Google renews the access token"]);
  expect(drive?.checks).toEqual([
    {
      step: "load",
      name: "Google renews the access token",
      ok: false,
      problem: "Google refused the refresh token: 400 invalid_grant",
    },
  ]);
});

// fails if: a writer's token with a line break, which `fetch` refuses and tells whole in its message, reaches the
// report, in part or whole (the reviewer's case: `Bearer ntn_… secondline` in the report)
it("the report holds no secret of a writer whose call fails with it in its message", async () => {
  const real = await fakeSide();
  // The real writer, as the command makes it: `fetch` refuses the header before anything is sent.
  const token = "ntn_syntheticcanarysecret\nsecondline";
  const writer = createNotionWriter({
    url: real.notion.url,
    version: NOTION_VERSION,
    token,
    rootPageId: ACME.handbook,
  });
  const secrets = new Secrets([...real.side.secrets.values, token]);
  const result = await runProof({
    ...RUN,
    real: { ...real.side, notion: { ...real.side.notion, writer }, secrets },
    recorded: (await fakeSide()).side,
  });

  const report = renderReport(result, { date: "2026-10-22", secrets }).markdown;
  expect(failed(result)).toContain("the writer prepares the test content");
  expect(report).toContain("is an invalid header value");
  expect(report).not.toContain("canary");
  expect(report).not.toContain("secondline");
});

// fails if: the report, which goes to the issue as a comment, carries a token, an id or a word of the accounts
it("the report holds no token, id or content of the accounts", async () => {
  const real = await fakeSide();
  const result = await runProof({
    ...RUN,
    real: { ...real.side, notion: { ...real.side.notion, url: await addingRequestId(real.notion.url) } },
    recorded: (await fakeSide()).side,
  });

  const report = renderReport(result, { date: "2026-10-22", secrets: real.side.secrets }).markdown;
  expect(report).toContain("GET /v1/pages/:id 200");
  // A field only the real service answers is told as a count, never by its name (the reviewer's round 5).
  expect(report).toContain("1 field only the real service has, at `$`");
  expect(report).not.toContain("request_id");
  for (const secret of [real.side.notion.token, real.side.google.refreshToken, real.side.google.client.secret]) {
    expect(report).not.toContain(secret);
  }
  for (const id of [ACME.handbook, ACME.beta, ACME_DRIVE.handbook, ACME_DRIVE.vacation, RUN.runId]) {
    expect(report).not.toContain(id);
  }
  for (const word of ["Handbook", "Vacation", "Holidays"]) expect(report).not.toContain(word);
});

// fails if: the proof passes when a service tells a refused token as anything the sync does not take as a reason to
// wait for a reconnection (#255): the sync would end in error, or take documents out of the Core, instead of pausing
it("a refused token told as anything but unauthorized fails the proof, since the sync would not pause", async () => {
  const real = await fakeSide();
  const result = await runProof({
    ...RUN,
    real: {
      ...real.side,
      notion: { ...real.side.notion, url: await refusingWith403(real.notion.url) },
      google: { ...real.side.google, driveUrl: await refusingWith403(real.drive.url) },
    },
    recorded: (await fakeSide()).side,
  });

  const refusals = result.sources.flatMap((source) =>
    source.checks.filter((check) => check.name === "a refused token pauses the sync for reconnecting"),
  );
  expect(result.ok).toBe(false);
  expect(failed(result)).toEqual([
    "a refused token pauses the sync for reconnecting",
    "a refused token pauses the sync for reconnecting",
  ]);
  expect(refusals.map((check) => check.problem)).toEqual([
    "told as not_found, not unauthorized: the sync would not wait for a reconnection",
    "told as not_found, not unauthorized: the sync would not wait for a reconnection",
  ]);
});

// fails if: a token of the Ágora that Notion refuses is told as one error per read, or lets the writer write test
// content nothing will read; the sync would pause on it (needs_reconnecting, #255), and the proof says so once
it("a token of the Ágora that Notion refuses is told as the pause, once, and nothing is written", async () => {
  const real = await fakeSide();
  const setUps: string[] = [];
  const writer = {
    ...real.side.notion.writer,
    setUp: (runId: string) => {
      setUps.push(runId);
      return real.side.notion.writer.setUp(runId);
    },
  };
  const result = await runProof({
    ...RUN,
    real: { ...real.side, notion: { ...real.side.notion, token: "a token Notion no longer takes", writer } },
    recorded: (await fakeSide()).side,
  });

  const notion = result.sources.find((source) => source.name === "Notion");
  expect(result.ok).toBe(false);
  expect(notion?.checks).toEqual([
    { step: "load", name: "a refused token pauses the sync for reconnecting", ok: true },
    {
      step: "load",
      name: "Notion takes the Ágora's token",
      ok: false,
      problem:
        "refused: a connector with this token waits in needs_reconnecting until an Owner reconnects it (#255); a new token: docs/real-sources-proof.md",
    },
    { step: "delete", name: "the writer takes the test content away", ok: true },
  ]);
  expect(setUps).toEqual([]);
});
