import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import {
  CollectionResponse,
  fromPublicId,
  RoomListResponse,
  ToolResponse,
  toPublicId,
  WorkspaceResponse,
} from "@agora/contracts";
import { applyMigrations, closeDb, createDb } from "@agora/domain";
import { cookiesOf, createScratchDatabase, makeTestDeps, startFakeLinearMcpServer } from "@agora/domain/testing";
import { startOtlpReceiver } from "@agora/telemetry/testing";
import { afterEach, expect, inject, it } from "vitest";
import { expectJson } from "./testing/expect-json.ts";

// Provided by tests/global-setup.ts, which this package's type check does not include.
declare module "vitest" {
  export interface ProvidedContext {
    redisUrl: string;
  }
}

const API_DIR = fileURLToPath(new URL("..", import.meta.url));
// makeTestDeps() replaces the global fetch with the OAuth fake; these requests go to a real process.
const fetch = globalThis.fetch;

// Each test starts a database and an API process, and stops it after the export: seconds, not the default 5.
const PROCESS_TIMEOUT_MS = 20_000;

// SpanKind in OTLP: 2 is SERVER, 3 is CLIENT.
const SERVER = 2;
const CLIENT = 3;
// Status.StatusCode in OTLP: 2 is ERROR.
const SPAN_STATUS_ERROR = 2;

const stops: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  await Promise.all(stops.splice(0).map((stop) => stop()));
});

/** A port nothing listens on. */
async function freePort(): Promise<number> {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  await new Promise((resolve) => server.close(resolve));
  if (address === null || typeof address === "string") throw new Error("no TCP port");
  return address.port;
}

/**
 * The API as its image runs it: a process started with `node --import` of the telemetry entry, on a migrated
 * database of its own, exporting to a fake OTLP receiver. `stop()` sends SIGTERM and resolves once it exited, after
 * the telemetry sent what it had queued.
 */
async function apiWithTelemetry(env: Record<string, string> = {}) {
  const receiver = await startOtlpReceiver();
  const databaseUrl = await createScratchDatabase();
  await applyMigrations({ databaseUrl });
  const child: ChildProcessWithoutNullStreams = spawn(
    process.execPath,
    ["--import", "./src/instrument.ts", "src/main.ts"],
    {
      cwd: API_DIR,
      env: {
        API_DATABASE_URL: databaseUrl,
        REDIS_URL: inject("redisUrl"),
        HOST: "127.0.0.1",
        // The API takes a free port and reports it in "api listening": a port picked here could be taken first (#367).
        PORT: "0",
        NODE_ENV: "development",
        DEV_SIGN_IN: "true",
        // #1074: these tests create workspaces without a sign-up invite, as the rest of the suite does.
        SIGN_UP: "open",
        // #1413 (ADR-0173): open sign-up starts only with the Trial's credits enforced.
        BILLING_ENFORCEMENT: "on",
        BETTER_AUTH_SECRET: "a-secret-of-at-least-thirty-two-characters",
        BETTER_AUTH_URL: "http://127.0.0.1/api/auth",
        GOOGLE_CLIENT_ID: "unused",
        GOOGLE_CLIENT_SECRET: "unused",
        MICROSOFT_CLIENT_ID: "unused",
        MICROSOFT_CLIENT_SECRET: "unused",
        OTEL_EXPORTER_OTLP_ENDPOINT: receiver.endpoint,
        OTEL_EXPORTER_OTLP_HEADERS: "authorization=Basic dGVzdDp0ZXN0",
        OTEL_SERVICE_NAME: "agora-api-test",
        ...env,
      },
    },
  );
  const stdout: Array<Record<string, unknown>> = [];
  const listening = Promise.withResolvers<number>();
  createInterface({ input: child.stdout }).on("line", (line) => {
    const parsed: Record<string, unknown> = JSON.parse(line);
    stdout.push(parsed);
    if (parsed.msg === "api listening") listening.resolve(Number(parsed.port));
  });
  const stderr: string[] = [];
  child.stderr.on("data", (chunk) => stderr.push(String(chunk)));
  const exited = once(child, "exit").then(([code]) => code);
  void exited.then(() =>
    listening.reject(new Error(`the API exited before listening: ${JSON.stringify(stdout)} ${stderr.join("")}`)),
  );
  let stopped = false;
  const stop = async () => {
    if (!stopped) {
      stopped = true;
      child.kill("SIGTERM");
    }
    const code = await exited;
    await receiver.close();
    return code;
  };
  stops.push(stop);
  const port = await listening.promise;
  return { url: `http://127.0.0.1:${port}`, databaseUrl, receiver, stdout, stderr, stop };
}

/**
 * A collector that is down the worst way: it takes the connection and never answers, so an export waits for its own
 * timeout (10 s in the OTLP exporter) instead of failing at once.
 */
async function hangingCollector(): Promise<string> {
  const sockets = new Set<import("node:net").Socket>();
  const server = createServer((socket) => sockets.add(socket)).listen(0, "127.0.0.1");
  await once(server, "listening");
  stops.push(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no TCP port");
  return `http://127.0.0.1:${address.port}`;
}

// fails if: with the collector down, the API's exit waits for the exporter past its deadline (3 s), or ends as a
// failure (#22)
it(
  "with the collector down, the API exits within the telemetry's deadline and with code 0",
  async () => {
    const api = await apiWithTelemetry({ OTEL_EXPORTER_OTLP_ENDPOINT: await hangingCollector() });
    expect((await fetch(`${api.url}/health`)).status).toBe(200);

    const stopping = performance.now();
    expect(await api.stop()).toBe(0);

    expect(performance.now() - stopping).toBeLessThan(5_000);
  },
  PROCESS_TIMEOUT_MS,
);

// fails if: a request leaves no server span named by its route, or its log line is not tied to the same trace
it(
  "a request exports a server span named by its route, a Postgres span and its log line in the same trace",
  async () => {
    const api = await apiWithTelemetry();

    const res = await fetch(`${api.url}/health`);
    expect(res.status).toBe(200);
    expect(await api.stop()).toBe(0);

    const server = api.receiver.spans.filter((span) => span.kind === SERVER);
    expect(server).toHaveLength(1);
    expect(server[0]).toMatchObject({
      service: "agora-api-test",
      name: "GET /health",
      attributes: { "http.request.method": "GET", "http.route": "/health", "http.response.status_code": 200 },
    });
    expect(server[0]?.durationNanos).toBeGreaterThan(0);
    const traceId = server[0]?.traceId;
    expect(traceId).toMatch(/^[0-9a-f]{32}$/);
    const queries = api.receiver.spans.filter((span) => span.kind === CLIENT && span.traceId === traceId);
    expect(queries.map((span) => [span.name, span.attributes["db.system.name"]])).toContainEqual([
      "SELECT",
      "postgresql",
    ]);
    const line = api.stdout.find((entry) => entry.msg === "request completed");
    expect(line).toMatchObject({ path: "/health", status: 200, trace_id: traceId, span_id: server[0]?.spanId });
    expect(api.receiver.logs.find((log) => log.body === "request completed")).toMatchObject({
      service: "agora-api-test",
      severity: "INFO",
      traceId,
      spanId: server[0]?.spanId,
      attributes: { path: "/health", status: 200, requestId: line?.requestId },
    });
    // The credential of OTEL_EXPORTER_OTLP_HEADERS reaches the receiver.
    expect(api.receiver.raw.every((request) => request.headers.authorization === "Basic dGVzdDp0ZXN0")).toBe(true);
  },
  PROCESS_TIMEOUT_MS,
);

// fails if: a 5xx leaves its server span without the error status, or without the status code as error.type
it(
  "a 5xx response exports its server span with the error status and the status code as error.type",
  async () => {
    // Nothing listens on this port: the API starts, and /health answers 503 naming Redis as down.
    const api = await apiWithTelemetry({ REDIS_URL: `redis://127.0.0.1:${await freePort()}` });

    const res = await fetch(`${api.url}/health`);
    expect(res.status).toBe(503);
    expect(await api.stop()).toBe(0);

    const server = api.receiver.spans.filter((span) => span.kind === SERVER);
    expect(server).toHaveLength(1);
    expect(server[0]).toMatchObject({
      name: "GET /health",
      attributes: { "http.response.status_code": 503, "error.type": "503" },
      status: { code: SPAN_STATUS_ERROR, message: "" },
    });
  },
  PROCESS_TIMEOUT_MS,
);

// fails if: a caller's `tracestate`, `traceparent` or `baggage` reaches an exported span or log, raw or decoded, or a
// line of the standard output, or the request goes on in the caller's trace: the API is the public door, and a
// trace starts in it (#360, ADR-0014)
it(
  "a request's tracestate, traceparent and baggage reach neither the telemetry nor the standard output",
  async () => {
    const api = await apiWithTelemetry();
    const caller = "0af7651916cd43dd8448eb211c80319c";

    const res = await fetch(`${api.url}/health`, {
      headers: {
        traceparent: `00-${caller}-b7ad6b7169203331-01`,
        tracestate: "broken=zzcanary-tracestate,=",
        baggage: "user.email=zzcanary-baggage",
      },
    });
    expect(res.status).toBe(200);
    expect(await api.stop()).toBe(0);

    const server = api.receiver.spans.filter((span) => span.kind === SERVER);
    expect(server.map((span) => span.name)).toEqual(["GET /health"]);
    expect(server[0]?.traceId).not.toBe(caller);
    expect(server[0]?.parentSpanId).toBe("");
    const everything = [
      ...api.receiver.raw.map((request) => request.body.toString("latin1")),
      JSON.stringify(api.stdout),
      api.stderr.join(""),
    ].join("\n");
    expect(everything).toContain("request completed");
    expect(everything).not.toContain("zzcanary");
    expect(everything).not.toContain(caller);
  },
  PROCESS_TIMEOUT_MS,
);

const message = "zzcanary-message-text";
const name = "Zzcanary Person Name";
const email = "zzcanary-email@acme.test";
const ip = "203.0.113.77";

/** The canaries found in what the receiver got, raw and decoded, and in the standard output; in any case. */
function canariesIn(api: {
  receiver: { raw: Array<{ body: Buffer }>; spans: unknown[]; logs: unknown[] };
  stdout: unknown[];
}) {
  const everything = [
    ...api.receiver.raw.map((request) => request.body.toString("latin1")),
    JSON.stringify(api.receiver.spans),
    JSON.stringify(api.receiver.logs),
    JSON.stringify(api.stdout),
  ]
    .join("\n")
    .toLowerCase();
  return [message, name, email, ip, "zzcanary"].filter((canary) => everything.includes(canary.toLowerCase()));
}

// fails if: any exported span or log, or any line of the standard output, carries the text of a Room message, the
// name or the email of a person, or their IP
it(
  "no exported span or log carries a message, a name, an email or an IP",
  async () => {
    const api = await apiWithTelemetry();
    const deps = makeTestDeps({ db: createDb({ url: api.databaseUrl }) }, { directSignIn: true });
    const person = await deps.identity.directSignIn?.createPerson({ name, email });
    await closeDb(deps.db);
    if (person === undefined) throw new Error("the development identity offers no direct sign-in");
    const client = { "x-forwarded-for": ip, "x-real-ip": ip, "user-agent": `${name} ${email}` };

    const signedIn = await fetch(`${api.url}/auth/sign-in-as/${toPublicId("user", person.userId)}?returnTo=/`, {
      headers: client,
      redirect: "manual",
    });
    // The browser on a page of the app: its origin goes with every change (ADR-0055).
    const session = {
      ...client,
      cookie: cookiesOf(signedIn),
      origin: "http://127.0.0.1",
      "content-type": "application/json",
    };
    const workspace = await fetch(`${api.url}/workspaces`, {
      method: "POST",
      headers: session,
      body: JSON.stringify({ name: "Acme" }),
    });
    expect(workspace.status).toBe(201);
    const rooms = await expectJson(await fetch(`${api.url}/rooms`, { headers: session }), 200, RoomListResponse);
    const roomId = rooms.rooms[0]?.id ?? "";
    const posted = await fetch(`${api.url}/rooms/${roomId}/messages?note=${message}`, {
      method: "POST",
      headers: session,
      body: JSON.stringify({ eventId: crypto.randomUUID(), text: message }),
    });
    expect(posted.status).toBe(201);
    const read = await fetch(`${api.url}/rooms/${roomId}/events`, { headers: session });
    expect(await read.text()).toContain(message);
    const missing = await fetch(`${api.url}/rooms/${message}?q=${encodeURIComponent(email)}`, { headers: session });
    expect(missing.status).toBe(400);
    expect(await api.stop()).toBe(0);

    expect(api.receiver.spans.map((span) => span.name)).toContain("POST /rooms/:roomId/messages");
    expect(api.receiver.logs.length).toBeGreaterThan(0);
    expect(canariesIn(api)).toEqual([]);
    const keys = api.receiver.spans.flatMap((span) => Object.keys(span.attributes));
    expect(keys.filter((key) => /^(client|network\.peer|user_agent|url)\./.test(key))).toEqual([]);
  },
  PROCESS_TIMEOUT_MS,
);

// fails if: granting access to a Collection does not export the count of active grants, or the count carries the
// workspace's id (#245, ADR-0014)
it(
  "a grant exports the count of active grants, without the workspace",
  async () => {
    const api = await apiWithTelemetry();
    const deps = makeTestDeps({ db: createDb({ url: api.databaseUrl }) }, { directSignIn: true });
    const person = await deps.identity.directSignIn?.createPerson({ name: "Ada", email: "ada@acme.test" });
    await closeDb(deps.db);
    if (person === undefined) throw new Error("the development identity offers no direct sign-in");
    const signedIn = await fetch(`${api.url}/auth/sign-in-as/${toPublicId("user", person.userId)}?returnTo=/`, {
      redirect: "manual",
    });
    const session = { cookie: cookiesOf(signedIn), origin: "http://127.0.0.1", "content-type": "application/json" };
    const post = (path: string, body: unknown) =>
      fetch(`${api.url}${path}`, { method: "POST", headers: session, body: JSON.stringify(body) });
    const workspace = await expectJson(await post("/workspaces", { name: "Acme" }), 201, WorkspaceResponse);
    const collection = await expectJson(
      await post("/collections", { name: "Sales", items: [] }),
      201,
      CollectionResponse,
    );
    // The Owner grants to themselves: any person of the workspace may hold a grant, and no second session is needed.
    const granted = await fetch(`${api.url}/collections/${collection.id}/grants/${toPublicId("user", person.userId)}`, {
      method: "PUT",
      headers: session,
    });
    expect(granted.status).toBe(204);
    expect(await api.stop()).toBe(0);

    const exported = api.receiver.raw
      .filter((request) => request.path === "/v1/metrics")
      .map((request) => request.body.toString("latin1"))
      .join("\n");
    const workspaceId = fromPublicId("workspace", workspace.id) ?? workspace.id;
    expect({
      grants: exported.includes("agora.library.grant.active"),
      workspace: [workspace.id, workspaceId, "agora.workspace.id"].filter((id) => exported.includes(id)),
    }).toEqual({ grants: true, workspace: [] });
  },
  PROCESS_TIMEOUT_MS,
);

// fails if: reading a Tool's operations leaves no span tool_server.list with its outcome and count, is not counted, or
// the token or the server's address reaches a span, a metric or a log line (#382, ADR-0014)
it(
  "creating a Tool exports tool_server.list and its count, and never the token nor the server's address",
  async () => {
    const token = "lin_api_zzcanary-token-of-the-tool";
    const linear = await startFakeLinearMcpServer(token);
    stops.push(() => linear.close());
    // The vault, faked at the network edge: it keeps whatever token it is given.
    const vault = createHttpServer((request, response) => {
      request.resume().on("end", () => {
        response.writeHead(201, { "content-type": "application/json" });
        response.end(JSON.stringify({ credential_id: `credential_${randomUUID()}` }));
      });
    }).listen(0, "127.0.0.1");
    await once(vault, "listening");
    stops.push(() => new Promise((resolve) => vault.close(resolve)));
    const vaultAddress = vault.address();
    if (vaultAddress === null || typeof vaultAddress === "string") throw new Error("no TCP port");
    const api = await apiWithTelemetry({
      TOOL_SERVER_ALLOWED_HOSTS: linear.host,
      CREDENTIALS_URL: `http://127.0.0.1:${vaultAddress.port}`,
      CREDENTIALS_API_TOKEN: "test-token-of-the-api-service-0000000000",
    });
    const deps = makeTestDeps({ db: createDb({ url: api.databaseUrl }) }, { directSignIn: true });
    const person = await deps.identity.directSignIn?.createPerson({ name: "Ada", email: "ada@acme.test" });
    await closeDb(deps.db);
    if (person === undefined) throw new Error("the development identity offers no direct sign-in");
    const signedIn = await fetch(`${api.url}/auth/sign-in-as/${toPublicId("user", person.userId)}?returnTo=/`, {
      redirect: "manual",
    });
    const session = { cookie: cookiesOf(signedIn), origin: "http://127.0.0.1", "content-type": "application/json" };
    const post = (path: string, body: unknown) =>
      fetch(`${api.url}${path}`, { method: "POST", headers: session, body: JSON.stringify(body) });
    await expectJson(await post("/workspaces", { name: "Acme" }), 201, WorkspaceResponse);
    const tool = { name: "Linear", serverUrl: linear.url, token, accountName: "agora-bot@acme.test", audience: null };
    await expectJson(await post("/library/tools", tool), 201, ToolResponse);
    expect((await post("/library/tools", { ...tool, token: "lin_api_zzcanary-wrong" })).status).toBe(422);
    expect(await api.stop()).toBe(0);

    const lists = api.receiver.spans.filter((span) => span.name === "tool_server.list");
    expect(lists.map((span) => span.attributes)).toEqual([
      {
        "agora.tool_server.outcome": "ok",
        "agora.tool_server.operation_count": 3,
        // #1402: how many of them no run can be offered.
        "agora.tool_server.invalid_operation_count": 0,
      },
      { "agora.tool_server.outcome": "token_refused" },
    ]);
    const metrics = api.receiver.raw
      .filter((request) => request.path === "/v1/metrics")
      .map((request) => request.body.toString("latin1"))
      .join("\n");
    expect(metrics.includes("agora.tool_server.call.count")).toBe(true);
    const everything = [
      ...api.receiver.raw.map((request) => request.body.toString("latin1")),
      ...api.stdout.map((line) => JSON.stringify(line)),
    ].join("\n");
    expect(["zzcanary", linear.host, linear.url].filter((secret) => everything.includes(secret))).toEqual([]);
  },
  PROCESS_TIMEOUT_MS,
);

// fails if: the canary search misses a canary in a different case or only in the raw body
it("the canary search finds a canary in any case, anywhere the receiver or the output got it", () => {
  const found = canariesIn({
    receiver: { raw: [{ body: Buffer.from(`\n\u0005${message.toUpperCase()}`) }], spans: [], logs: [] },
    stdout: [{ msg: "x", detail: ip }],
  });

  expect(found).toEqual([message, ip, "zzcanary"]);
});
