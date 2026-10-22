import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { afterEach, expect, it } from "vitest";
import { ACME_DRIVE } from "../testing/fake-drive.ts";
import { ACME } from "../testing/fake-notion.ts";
import { type FakeSide, startFakeSide } from "./fake-side.ts";
import { renderReport } from "./report.ts";
import { type ProofResult, runProof } from "./run.ts";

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

// fails if: the report, which goes to the issue as a comment, carries a token, an id or a word of the accounts
it("the report holds no token, id or content of the accounts", async () => {
  const real = await fakeSide();
  const result = await runProof({
    ...RUN,
    real: { ...real.side, notion: { ...real.side.notion, url: await addingRequestId(real.notion.url) } },
    recorded: (await fakeSide()).side,
  });

  const report = renderReport(result, { date: "2026-10-22" });
  expect(report).toContain("GET /v1/pages/:id 200");
  expect(report).toContain("request_id: string");
  for (const secret of [real.side.notion.token, real.side.google.refreshToken, real.side.google.client.secret]) {
    expect(report).not.toContain(secret);
  }
  for (const id of [ACME.handbook, ACME.beta, ACME_DRIVE.handbook, ACME_DRIVE.vacation, RUN.runId]) {
    expect(report).not.toContain(id);
  }
  for (const word of ["Handbook", "Vacation", "Holidays"]) expect(report).not.toContain(word);
});
