import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { toPublicId } from "@agora/contracts";
import { applyMigrations, closeDb, createDb, createOpenAiModels, listRoomEvents } from "@agora/domain";
import {
  cookiesOf,
  createScratchDatabase,
  FakeOpenAiResponses,
  makeTestDeps,
  mentionOf,
  roomWithAgent,
} from "@agora/domain/testing";
import { startOtlpReceiver } from "@agora/telemetry/testing";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { afterAll, afterEach, beforeAll, expect, inject, it } from "vitest";
import { startTemporal } from "./testing/temporal.ts";

// #173, item 4: a mention's run is one trace from the API's request to the model's call, across Temporal, and
// nothing a person wrote, nor their name or email, leaves in it. The API and the worker run as their images run
// them, each a process started with `node --import` of its telemetry entry, exporting to one fake OTLP receiver.

// Provided by tests/global-setup.ts, which this package's type check does not include.
declare module "vitest" {
  export interface ProvidedContext {
    redisUrl: string;
  }
}

const WORKER_DIR = fileURLToPath(new URL("..", import.meta.url));
const API_DIR = fileURLToPath(new URL("../../api", import.meta.url));
// makeTestDeps() replaces the global fetch with the OAuth fake; these requests go to a real process.
const fetch = globalThis.fetch;

// SpanKind in OTLP: 2 is SERVER, 3 is CLIENT.
const SERVER = 2;
const CLIENT = 3;

let env: TestWorkflowEnvironment;
beforeAll(async () => {
  env = await startTemporal();
});
afterAll(async () => {
  await env?.teardown();
});

const stops: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  await Promise.all(stops.splice(0).map((stop) => stop()));
});

/** A port nothing listens on: the API's configuration refuses PORT=0. */
async function freePort(): Promise<number> {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  await new Promise((resolve) => server.close(resolve));
  if (address === null || typeof address === "string") throw new Error("no TCP port");
  return address.port;
}

/**
 * A service started as its image starts it, from its source: `node --import ./src/instrument.ts src/main.ts` in
 * `dir`, with `env` only. Resolves once it wrote the line `ready`; `stop()` sends SIGTERM and resolves with the exit
 * code, after the telemetry sent what it had queued.
 */
async function startService(dir: string, env: Record<string, string>, ready: string) {
  const child: ChildProcessWithoutNullStreams = spawn(
    process.execPath,
    ["--import", "./src/instrument.ts", "src/main.ts"],
    { cwd: dir, env },
  );
  const stdout: Array<Record<string, unknown>> = [];
  const started = Promise.withResolvers<Record<string, unknown>>();
  createInterface({ input: child.stdout }).on("line", (line) => {
    const parsed: Record<string, unknown> = JSON.parse(line);
    stdout.push(parsed);
    if (parsed.msg === ready) started.resolve(parsed);
  });
  const stderr: string[] = [];
  child.stderr.on("data", (chunk) => stderr.push(String(chunk)));
  const exited = once(child, "exit").then(([code]) => code);
  void exited.then(() =>
    started.reject(new Error(`${dir} exited before "${ready}": ${JSON.stringify(stdout)} ${stderr.join("")}`)),
  );
  let stopped = false;
  const stop = async () => {
    if (!stopped) {
      stopped = true;
      child.kill("SIGTERM");
    }
    return exited;
  };
  stops.push(stop);
  return { line: await started.promise, stdout, stop };
}

const message = "zzcanary-message-text";
const reply = "zzcanary-reply-text";
const person = { subject: "google-zzcanary", email: "zzcanary-email@acme.test", name: "Zzcanary Person Name" };

/** The canaries found in what the receiver got, raw and decoded, and in the standard outputs; in any case. */
function canariesIn(...sources: unknown[]): string[] {
  const everything = sources
    .map((source) => (Buffer.isBuffer(source) ? source.toString("latin1") : JSON.stringify(source)))
    .join("\n")
    .toLowerCase();
  return [message, reply, person.name, person.email, "zzcanary"].filter((canary) =>
    everything.includes(canary.toLowerCase()),
  );
}

// fails if: the API's request, the Temporal hops and the model's call are not one trace, the model's span lacks the
// model, the tokens or the cost, the worker's log line is not tied to its span, or any of it carries what the person
// wrote, the reply, their name or their email
it("a mention's run is one trace from the API's request to the model's call, without the conversation", async () => {
  const receiver = await startOtlpReceiver();
  stops.push(receiver.close);
  const openai = new FakeOpenAiResponses().willAnswer({
    kind: "reply",
    text: reply,
    usage: { input: 1000, output: 500 },
  });
  const openaiUrl = await openai.start();
  stops.push(() => openai.stop());
  const databaseUrl = await createScratchDatabase();
  await applyMigrations({ databaseUrl });
  const db = createDb({ url: databaseUrl });
  const deps = makeTestDeps({ db, modelProviders: [createOpenAiModels()] });
  const { owner, roomId, agentId } = await roomWithAgent(deps, person, "we ship on Friday", { model: "gpt-4.1" });
  const common = {
    API_DATABASE_URL: databaseUrl,
    REDIS_URL: inject("redisUrl"),
    TEMPORAL_ADDRESS: env.address,
    TEMPORAL_NAMESPACE: env.namespace ?? "default",
    OTEL_EXPORTER_OTLP_ENDPOINT: receiver.endpoint,
  };
  const worker = await startService(
    WORKER_DIR,
    {
      ...common,
      OPENAI_API_KEY: "test-key",
      OPENAI_BASE_URL: openaiUrl,
      OTEL_SERVICE_NAME: "agora-run-worker-test",
    },
    "run worker started",
  );
  const api = await startService(
    API_DIR,
    {
      ...common,
      HOST: "127.0.0.1",
      PORT: String(await freePort()),
      NODE_ENV: "development",
      DEV_SIGN_IN: "true",
      BETTER_AUTH_SECRET: "a-secret-of-at-least-thirty-two-characters",
      BETTER_AUTH_URL: "http://127.0.0.1/api/auth",
      GOOGLE_CLIENT_ID: "unused",
      GOOGLE_CLIENT_SECRET: "unused",
      MICROSOFT_CLIENT_ID: "unused",
      MICROSOFT_CLIENT_SECRET: "unused",
      OTEL_SERVICE_NAME: "agora-api-test",
    },
    "api listening",
  );
  const apiUrl = `http://127.0.0.1:${api.line.port}`;

  const signedIn = await fetch(`${apiUrl}/auth/sign-in-as/${toPublicId("user", owner.userId)}?returnTo=/`, {
    redirect: "manual",
  });
  const text = `@Atlas ${message}`;
  const posted = await fetch(`${apiUrl}/rooms/${toPublicId("room", roomId)}/messages`, {
    method: "POST",
    headers: { cookie: cookiesOf(signedIn), "content-type": "application/json" },
    body: JSON.stringify({
      eventId: crypto.randomUUID(),
      text,
      ...publicMentions(mentionOf(text, agentId)),
    }),
  });
  expect(posted.status).toBe(201);
  await expect
    .poll(
      async () => {
        const log = await listRoomEvents(deps, owner, { roomId, limit: 50 });
        return log.ok
          ? log.value.events.flatMap((e) => (e.type === "run.state_changed" ? [e.payload.status] : []))
          : [];
      },
      { timeout: 30_000, interval: 250 },
    )
    .toContain("done");
  expect(await api.stop()).toBe(0);
  expect(await worker.stop()).toBe(0);
  await closeDb(db);

  const request = receiver.spans.find((span) => span.kind === SERVER && span.name === "POST /rooms/:roomId/messages");
  expect(request?.service).toBe("agora-api-test");
  const trace = receiver.spans.filter((span) => span.traceId === request?.traceId);
  const named = (name: string) => trace.find((span) => span.name === name);
  // fails if: a hop is missing, or opens a trace of its own
  for (const [name, service] of [
    ["SignalWithStartWorkflow:agentQueueWorkflow", "agora-api-test"],
    ["RunWorkflow:agentQueueWorkflow", "agora-run-worker-test"],
    ["StartChildWorkflow:agentRunWorkflow", "agora-run-worker-test"],
    ["RunWorkflow:agentRunWorkflow", "agora-run-worker-test"],
    ["RunActivity:generateReply", "agora-run-worker-test"],
  ]) {
    expect({ name, service: named(name ?? "")?.service }).toEqual({ name, service });
  }
  const model = named("chat gpt-4.1");
  expect(model).toMatchObject({
    service: "agora-run-worker-test",
    kind: CLIENT,
    parentSpanId: named("RunActivity:generateReply")?.spanId,
    attributes: {
      "gen_ai.operation.name": "chat",
      "gen_ai.request.model": "gpt-4.1",
      "gen_ai.usage.input_tokens": 1000,
      "gen_ai.usage.output_tokens": 500,
      "agora.gen_ai.cost_usd": 0.006,
    },
  });
  expect(model?.durationNanos).toBeGreaterThan(0);
  // The worker's log line of the model's turn, in the standard output and by OTLP, tied to the activity's span.
  const activity = named("RunActivity:generateReply");
  expect(worker.stdout.find((line) => line.msg === "run reply generated")).toMatchObject({
    trace_id: request?.traceId,
    span_id: activity?.spanId,
  });
  expect(receiver.logs.find((log) => log.body === "run reply generated")).toMatchObject({
    service: "agora-run-worker-test",
    traceId: request?.traceId,
    spanId: activity?.spanId,
  });
  // The model did get the conversation: the canary is absent from the telemetry because it was kept out of it.
  expect(JSON.stringify(openai.requests)).toContain(message);
  expect(
    canariesIn(...receiver.raw.map((r) => r.body), receiver.spans, receiver.logs, worker.stdout, api.stdout),
  ).toEqual([]);
});

/** The mention of the test helper, with the agent's id as the API takes it. */
function publicMentions(mention: ReturnType<typeof mentionOf>) {
  const toAgent = <T extends { id: string }>(item: T) => ({ ...item, id: toPublicId("agent", item.id) });
  return { mentions: mention.mentions?.map(toAgent) ?? [], mentionSpans: mention.mentionSpans?.map(toAgent) ?? [] };
}
