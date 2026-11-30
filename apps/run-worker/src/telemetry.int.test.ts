import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { runWorkflowId, toPublicId } from "@agora/contracts";
import {
  addRoomAgent,
  applyMigrations,
  closeDb,
  createAgent,
  createDb,
  createOpenAiModels,
  listOutputChecks,
  listRoomEvents,
} from "@agora/domain";
import {
  collectionInRoom,
  cookiesOf,
  createScratchDatabase,
  FakeOpenAiResponses,
  giveAtlasTools,
  linearTool,
  makeTestDeps,
  mentionOf,
  roomWithAgent,
  startFakeLinearMcpServer,
  toolServerFor,
} from "@agora/domain/testing";
import { startOtlpReceiver } from "@agora/telemetry/testing";
import { WorkflowNotFoundError } from "@temporalio/client";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { afterAll, afterEach, beforeAll, expect, inject, it } from "vitest";
import { productionWorkerEnv } from "./testing/production-env.ts";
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
  // #502: every test's worker polls the same task queue of the file's one Temporal. A test that ended mid-run (its
  // time ran out) leaves the run open, and the next test's worker would take it and export its spans to that test's
  // receiver; a Room's schedule closes on its own once idle, so only an interrupted test leaves anything open.
  for await (const open of env.client.workflow.list({ query: 'ExecutionStatus = "Running"' })) {
    await env.client.workflow
      .getHandle(open.workflowId, open.runId)
      .terminate("the test that started it ended")
      .catch((error: unknown) => {
        // A child closes with its parent: it may be gone by the time its turn comes.
        if (!(error instanceof WorkflowNotFoundError)) throw error;
      });
  }
});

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

/**
 * A Room with Atlas on `gpt-6-luna` in a scratch database, a fake model scripted with `answers`, and the fake receiver
 * the API and the worker export to. The API starts at once; the worker, when the test calls `startWorker()`.
 */
async function startStack(...answers: Parameters<FakeOpenAiResponses["willAnswer"]>) {
  return startStackExportingTo(undefined, ...answers);
}

/** `startStack`, with the API and the worker exporting to `collector` instead of the fake receiver. */
async function startStackExportingTo(
  collector: string | undefined,
  ...answers: Parameters<FakeOpenAiResponses["willAnswer"]>
) {
  const receiver = await startOtlpReceiver();
  stops.push(receiver.close);
  const openai = new FakeOpenAiResponses().willAnswer(...answers);
  const openaiUrl = await openai.start();
  stops.push(() => openai.stop());
  const databaseUrl = await createScratchDatabase();
  await applyMigrations({ databaseUrl });
  const db = createDb({ url: databaseUrl });
  stops.push(() => closeDb(db));
  const deps = makeTestDeps({ db, modelProviders: [createOpenAiModels()] });
  const { owner, roomId, agentId } = await roomWithAgent(deps, person, "we ship on Friday", { model: "gpt-6-luna" });
  const common = {
    API_DATABASE_URL: databaseUrl,
    REDIS_URL: inject("redisUrl"),
    TEMPORAL_ADDRESS: env.address,
    TEMPORAL_NAMESPACE: env.namespace ?? "default",
    OTEL_EXPORTER_OTLP_ENDPOINT: collector ?? receiver.endpoint,
    // #502: the spans leave while the processes run, as in the e2e, so a test waits for them instead of counting on
    // the exit's flush, which gives up after its deadline (3 s) with whatever is still queued.
    OTEL_BSP_SCHEDULE_DELAY: "200",
  };
  const api = await startService(
    API_DIR,
    {
      ...common,
      HOST: "127.0.0.1",
      // The API takes a free port and reports it in "api listening": a port picked here could be taken first (#367).
      PORT: "0",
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
  return {
    receiver,
    openai,
    api,
    deps,
    owner,
    roomId,
    agentId,
    /** The worker, with `env` added to what it starts with (#250: the Core it searches). */
    startWorker: (env: Record<string, string> = {}) =>
      startService(
        WORKER_DIR,
        productionWorkerEnv({
          ...common,
          OPENAI_API_KEY: "test-key",
          OPENAI_BASE_URL: openaiUrl,
          OTEL_SERVICE_NAME: "agora-run-worker-test",
          ...env,
        }),
        "run worker started",
      ),
    /**
     * The person's message mentioning Atlas, through the API, with `headers` added; its status. #385: or mentioning
     * `mentioned` instead.
     */
    mention: async (
      text: string,
      headers: Record<string, string> = {},
      mentioned: ReturnType<typeof mentionOf> = mentionOf(text, agentId),
    ) => {
      const posted = await fetch(`${apiUrl}/rooms/${toPublicId("room", roomId)}/messages`, {
        method: "POST",
        // The browser on a page of the app: its origin goes with every change (ADR-0055).
        headers: {
          ...headers,
          cookie: cookiesOf(signedIn),
          origin: "http://127.0.0.1",
          "content-type": "application/json",
        },
        body: JSON.stringify({ eventId: crypto.randomUUID(), text, ...publicMentions(mentioned) }),
      });
      return posted.status;
    },
    /** #386: a decision on the Room's request for an approval, through the API; its status. */
    decide: async (approvalId: string, decision: "approve" | "decline") => {
      const decided = await fetch(
        `${apiUrl}/rooms/${toPublicId("room", roomId)}/approvals/${toPublicId("approval", approvalId)}/decision`,
        {
          method: "POST",
          headers: { cookie: cookiesOf(signedIn), origin: "http://127.0.0.1", "content-type": "application/json" },
          body: JSON.stringify({ eventId: crypto.randomUUID(), decision }),
        },
      );
      return decided.status;
    },
    /** "Try again" on the line of the run `runId` (`run_…`), through the API; its status. */
    retry: async (runId: string) => {
      const retried = await fetch(`${apiUrl}/rooms/${toPublicId("room", roomId)}/runs/${runId}/retry`, {
        method: "POST",
        headers: { cookie: cookiesOf(signedIn), origin: "http://127.0.0.1" },
      });
      return retried.status;
    },
    /** Resolves once `count` runs of the Room ended `status`. */
    runsEnded: (status: "failed", count: number) =>
      expect
        .poll(
          async () => {
            const log = await listRoomEvents(deps, owner, { roomId, limit: 50 });
            return log.ok
              ? log.value.events.filter((e) => e.type === "run.state_changed" && e.payload.status === status).length
              : 0;
          },
          { timeout: 30_000, interval: 250 },
        )
        .toBe(count),
    /** The ids of the Room's runs, as the telemetry names them (`run_…`). */
    runIds: async () => {
      const log = await listRoomEvents(deps, owner, { roomId, limit: 50 });
      if (!log.ok) throw new Error(log.error.code);
      return [
        ...new Set(
          log.value.events.flatMap((e) => (e.type === "run.state_changed" ? [toPublicId("run", e.payload.runId)] : [])),
        ),
      ];
    },
    /**
     * #502: resolves once the receiver got at least `count[name]` spans named `name`, for each name. The spans leave
     * in batches, apart from the run's path to the Room, and a workflow's only once it closed, after the run is done.
     */
    spansArrived: (count: Record<string, number>) =>
      expect
        .poll(
          () =>
            Object.fromEntries(
              Object.entries(count).map(([name, least]) => [
                name,
                Math.min(least, receiver.spans.filter((span) => span.name === name).length),
              ]),
            ),
          { timeout: 30_000, interval: 100 },
        )
        .toEqual(count),
    /** Resolves once `count` runs of the Room are done. */
    runsDone: (count: number) =>
      expect
        .poll(
          async () => {
            const log = await listRoomEvents(deps, owner, { roomId, limit: 50 });
            return log.ok
              ? log.value.events.filter((e) => e.type === "run.state_changed" && e.payload.status === "done").length
              : 0;
          },
          { timeout: 30_000, interval: 250 },
        )
        .toBe(count),
  };
}

const REQUEST_SPAN = "POST /rooms/:roomId/messages";

// fails if: a startup or post segment disappears, loses its run/trace, or exports any conversation content
it("a run exports the commit, schedule, working, model and post segments with provider token timing", async () => {
  const { receiver, api, startWorker, mention, runsDone, runIds, spansArrived } = await startStack({
    kind: "reply",
    text: reply,
    usage: { input: 1, output: 1 },
  });
  const worker = await startWorker();
  expect(await mention(`@Atlas ${message}`)).toBe(201);
  await runsDone(1);
  // The post commits `done` before the workflow resumes to record its last phase; stopping there races that task.
  await spansArrived({
    [REQUEST_SPAN]: 1,
    "RunWorkflow:agentRunWorkflow": 1,
    "run.commit_to_signal": 1,
    "run.schedule_to_child": 1,
    "run.task_to_working": 1,
    "run.task_to_model": 1,
    "run.last_token_to_post": 1,
    "chat gpt-6-luna": 1,
  });
  expect(await worker.stop()).toBe(0);
  expect(await api.stop()).toBe(0);
  const [runId] = await runIds();
  const stages = receiver.spans.filter((span) => span.name.startsWith("run."));
  expect(stages.map((span) => span.name).sort()).toEqual([
    "run.commit_to_signal",
    "run.last_token_to_post",
    "run.schedule_to_child",
    "run.task_to_model",
    "run.task_to_working",
  ]);
  const request = receiver.spans.find((span) => span.name === REQUEST_SPAN);
  for (const span of stages) {
    expect(span.traceId).toBe(request?.traceId);
    expect(span.attributes).toEqual({ "agora.run.id": runId });
    expect(span.durationNanos).toBeGreaterThan(0);
  }
  expect(receiver.spans.find((span) => span.name === "chat gpt-6-luna")?.attributes).toMatchObject({
    "gen_ai.response.time_to_first_token": expect.any(Number),
    "agora.gen_ai.time_to_last_token": expect.any(Number),
  });
  expect(
    canariesIn(...receiver.raw.map((r) => r.body), receiver.spans, receiver.logs, worker.stdout, api.stdout),
  ).toEqual([]);
});

// fails if: the API's request, the Temporal hops and the model's call are not one trace, the model's span lacks the
// model, the tokens (the cached ones among the input's), the cost or the tokens of the context's section (#315), the
// worker's log line is not tied to its span, or any of it carries what the person wrote, the reply, their name (now
// also in the section of the prompt) or their email
it("a mention's run is one trace from the API's request to the model's call, without the conversation", async () => {
  // The provider counts the 2,000 cached tokens in its input; pi reports them apart, the convention counts them in.
  const { receiver, openai, api, startWorker, mention, runsDone, spansArrived } = await startStack({
    kind: "reply",
    text: reply,
    usage: { input: 1000, output: 500, cached: 2000 },
  });
  const worker = await startWorker();

  expect(await mention(`@Atlas ${message}`)).toBe(201);
  await runsDone(1);
  await spansArrived({
    [REQUEST_SPAN]: 1,
    "SignalWithStartWorkflow:roomScheduleWorkflow": 1,
    "RunWorkflow:roomScheduleWorkflow": 1,
    "StartChildWorkflow:agentRunWorkflow": 1,
    "RunWorkflow:agentRunWorkflow": 1,
    // ADR-0072: a new run generates by V3 with startup timing.
    "RunActivity:generateReplyV3": 1,
    "chat gpt-6-luna": 1,
  });
  await expect
    .poll(() => receiver.logs.some((log) => log.body === "run reply generated"), { timeout: 30_000, interval: 100 })
    .toBe(true);
  expect(await api.stop()).toBe(0);
  expect(await worker.stop()).toBe(0);

  const request = receiver.spans.find((span) => span.kind === SERVER && span.name === REQUEST_SPAN);
  expect(request?.service).toBe("agora-api-test");
  const trace = receiver.spans.filter((span) => span.traceId === request?.traceId);
  const named = (name: string) => trace.find((span) => span.name === name);
  // fails if: a hop is missing, or opens a trace of its own
  for (const [name, service] of [
    ["SignalWithStartWorkflow:roomScheduleWorkflow", "agora-api-test"],
    ["RunWorkflow:roomScheduleWorkflow", "agora-run-worker-test"],
    ["StartChildWorkflow:agentRunWorkflow", "agora-run-worker-test"],
    ["RunWorkflow:agentRunWorkflow", "agora-run-worker-test"],
    ["RunActivity:generateReplyV3", "agora-run-worker-test"],
  ]) {
    expect({ name, service: named(name ?? "")?.service }).toEqual({ name, service });
  }
  const model = named("chat gpt-6-luna");
  expect(model).toMatchObject({
    service: "agora-run-worker-test",
    kind: CLIENT,
    parentSpanId: named("RunActivity:generateReplyV3")?.spanId,
    attributes: {
      "gen_ai.operation.name": "chat",
      "gen_ai.request.model": "gpt-6-luna",
      "gen_ai.usage.input_tokens": 3000,
      "gen_ai.usage.output_tokens": 500,
      "gen_ai.usage.cache_read.input_tokens": 2000,
      "gen_ai.usage.cache_write.input_tokens": 0,
      "agora.gen_ai.cost_usd": 0.00037,
      // The section names today's weekday, so its length follows the real clock of the worker.
      "agora.run.context_section.tokens": expect.any(Number),
    },
  });
  expect(model?.durationNanos).toBeGreaterThan(0);
  // The worker's log line of the model's turn, in the standard output and by OTLP, tied to the activity's span.
  const activity = named("RunActivity:generateReplyV3");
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
  expect(JSON.stringify(openai.requests)).toContain(`the people ${person.name}`);
  expect(
    canariesIn(...receiver.raw.map((r) => r.body), receiver.spans, receiver.logs, worker.stdout, api.stdout),
  ).toEqual([]);
});

// fails if: a run enqueued while its Room's schedule is open goes on in the trace of the request that opened it,
// instead of its own: two mentions made before the worker is up end in one trace
it("each run stays in the trace of the request that asked for it, even when its Room's schedule was already open", async () => {
  const answer = { kind: "reply", text: reply, usage: { input: 1000, output: 500 } } as const;
  const { receiver, api, startWorker, mention, runsDone, spansArrived } = await startStack(answer, answer);

  // With the worker down, the first mention opens the Room's schedule and the second one only signals it.
  expect(await mention(`@Atlas ${message} one`)).toBe(201);
  expect(await mention(`@Atlas ${message} two`)).toBe(201);
  const worker = await startWorker();
  await runsDone(2);
  await spansArrived({ [REQUEST_SPAN]: 2, "RunWorkflow:agentRunWorkflow": 2 });
  expect(await api.stop()).toBe(0);
  expect(await worker.stop()).toBe(0);

  const requests = receiver.spans.filter((span) => span.kind === SERVER && span.name === REQUEST_SPAN);
  const runs = receiver.spans.filter((span) => span.name === "RunWorkflow:agentRunWorkflow");
  expect(new Set(requests.map((span) => span.traceId)).size).toBe(2);
  expect(runs.map((span) => span.service)).toEqual(["agora-run-worker-test", "agora-run-worker-test"]);
  for (const request of requests) {
    expect(runs.filter((run) => run.traceId === request.traceId)).toHaveLength(1);
  }
});

// fails if: a span of the run, the workflow's, an activity's, the model's or one of the automatic Postgres spans, does
// not carry the run's id under its own name, or any span names an attribute run_id, Temporal's name for its own ids
// (#22)
it("every span of a run carries agora.run.id, the Postgres ones included, and none is named run_id", async () => {
  const { receiver, api, startWorker, mention, runsDone, runIds, spansArrived } = await startStack({
    kind: "reply",
    text: reply,
    usage: { input: 1000, output: 500 },
  });
  const worker = await startWorker();

  expect(await mention(`@Atlas ${message}`)).toBe(201);
  await runsDone(1);
  await spansArrived({ "RunWorkflow:agentRunWorkflow": 1, "chat gpt-6-luna": 1 });
  expect(await api.stop()).toBe(0);
  expect(await worker.stop()).toBe(0);

  const [runId] = await runIds();
  const root = receiver.spans.find((span) => span.name === "RunWorkflow:agentRunWorkflow");
  const ofRun = new Set([root?.spanId]);
  // The run's spans: its workflow's and every span below it, in the order the receiver got them or not. #383: not the
  // Room schedule's handling of the run's `runFinished`, a span of the schedule's workflow below the run's signal.
  const ofOtherWorkflow = (span: (typeof receiver.spans)[number]) => span.name === "HandleSignal:runFinished";
  for (let grew = true; grew; ) {
    grew = false;
    for (const span of receiver.spans) {
      if (!ofRun.has(span.spanId) && ofRun.has(span.parentSpanId) && !ofOtherWorkflow(span)) {
        ofRun.add(span.spanId);
        grew = true;
      }
    }
  }
  const spans = receiver.spans.filter((span) => ofRun.has(span.spanId));
  expect(spans.some((span) => span.attributes["db.operation.name"] !== undefined)).toBe(true);
  expect(spans.some((span) => span.name === "chat gpt-6-luna")).toBe(true);
  expect(spans.filter((span) => span.attributes["agora.run.id"] !== runId).map((span) => span.name)).toEqual([]);
  expect(receiver.spans.filter((span) => "run_id" in span.attributes).map((span) => span.name)).toEqual([]);
});

// fails if: the run "Try again" launched does not carry the run it repeats in its spans, the Postgres ones included,
// and in its log lines, or the span of the step that ended the failed run does not say why (#233: the reason is told
// there and in the run's record, never in the Room)
it("a run tried again carries agora.run.retry_of in its spans and logs, and the failed run's end says why", async () => {
  const { receiver, api, startWorker, mention, retry, runsEnded, runsDone, runIds, spansArrived } = await startStack(
    { kind: "status", status: 400 },
    { kind: "reply", text: reply, usage: { input: 1000, output: 500 } },
  );
  const worker = await startWorker();

  expect(await mention(`@Atlas ${message}`)).toBe(201);
  await runsEnded("failed", 1);
  const [failed = ""] = await runIds();
  expect(await retry(failed)).toBe(201);
  await runsDone(1);
  await spansArrived({ "RunActivity:endRun": 1, "RunWorkflow:agentRunWorkflow": 2 });
  expect(await api.stop()).toBe(0);
  expect(await worker.stop()).toBe(0);

  const [, retried] = await runIds();
  const end = receiver.spans.find((span) => span.name === "RunActivity:endRun");
  expect(end?.attributes).toMatchObject({
    "agora.run.id": failed,
    "agora.run.status": "failed",
    "agora.run.outcome": "model_refused",
  });
  const ofRetry = receiver.spans.filter((span) => span.attributes["agora.run.id"] === retried);
  expect(ofRetry.some((span) => span.name === "chat gpt-6-luna")).toBe(true);
  expect(ofRetry.some((span) => span.attributes["db.operation.name"] !== undefined)).toBe(true);
  // Only these go without it: the workflow's spans, made in Temporal's sandbox, which no processor of the worker sees
  // open, and the local activity of the settings, which takes no request of the run.
  const without = ofRetry.filter((span) => span.attributes["agora.run.retry_of"] !== failed).map((span) => span.name);
  expect([...new Set(without)].sort()).toEqual([
    "RunActivity:runSettings",
    "RunWorkflow:agentRunWorkflow",
    // #383: the run tells its Room's schedule it ended.
    "SignalWorkflow:runFinished",
    "StartActivity:beginGeneration",
    // ADR-0072: a new run generates by V3 with startup timing.
    "StartActivity:generateReplyV3",
    "StartActivity:markRunWorking",
    "StartActivity:postGatedReplyV3",
    "StartActivity:runSettings",
    "run.last_token_to_post",
    "run.schedule_to_child",
    "run.task_to_working",
  ]);
  // #305: the post's span says what the gate decided, and how many times the run was redone before it.
  expect(ofRetry.find((span) => span.name === "RunActivity:postGatedReplyV3")?.attributes).toMatchObject({
    "agora.gate.decision": "released",
    "agora.gate.redo_count": 0,
  });
  const ofFailed = receiver.spans.filter((span) => span.attributes["agora.run.id"] === failed);
  expect(ofFailed.filter((span) => "agora.run.retry_of" in span.attributes).map((span) => span.name)).toEqual([]);
  expect(api.stdout.find((line) => line.msg === "run created" && line.retryOf === failed)).toMatchObject({
    runId: retried,
  });
  expect(
    worker.stdout
      .filter((line) => line.msg === "run state changed" && line.runId === retried)
      .map((line) => line.retryOf),
  ).toEqual([failed, failed]);
  expect(
    canariesIn(...receiver.raw.map((r) => r.body), receiver.spans, receiver.logs, worker.stdout, api.stdout),
  ).toEqual([]);
});

// fails if: the worker does not export the metrics of a finished run (its state, cost by workspace and model, tokens
// by model) to the OTLP endpoint (#22)
it("a finished run's metrics reach the OTLP endpoint", async () => {
  const { receiver, api, startWorker, mention, runsDone } = await startStack({
    kind: "reply",
    text: reply,
    usage: { input: 1000, output: 500 },
  });
  const worker = await startWorker();

  expect(await mention(`@Atlas ${message}`)).toBe(201);
  await runsDone(1);
  expect(await api.stop()).toBe(0);
  expect(await worker.stop()).toBe(0);

  const exported = receiver.raw
    .filter((request) => request.path === "/v1/metrics")
    .map((request) => request.body.toString("latin1"))
    .join("\n");
  for (const expected of [
    "agora.run.count",
    "agora.run.duration",
    "agora.run.cost",
    "agora.run.token.usage",
    // #383: the run's wait in its Room's schedule and the runs working in the Room as it started.
    "agora.schedule.wait",
    "agora.schedule.active",
    "agora.workspace.id",
    "gpt-6-luna",
    "posted",
  ]) {
    expect({ expected, found: exported.includes(expected) }).toEqual({ expected, found: true });
  }
  expect(canariesIn(exported)).toEqual([]);
});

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

// fails if: a collector that does not answer holds up a run, or the worker's exit waits for it past the telemetry's
// deadline (3 s) or ends as a failure (#22)
it("with the collector down, a run still ends at once and the worker exits within the deadline with code 0", async () => {
  const { api, startWorker, mention, runsDone } = await startStackExportingTo(await hangingCollector(), {
    kind: "reply",
    text: reply,
    usage: { input: 1000, output: 500 },
  });
  const worker = await startWorker();

  const asked = performance.now();
  expect(await mention(`@Atlas ${message}`)).toBe(201);
  await runsDone(1);
  expect(performance.now() - asked).toBeLessThan(10_000);

  const stopping = performance.now();
  expect(await worker.stop()).toBe(0);
  expect(performance.now() - stopping).toBeLessThan(5_000);
  expect(await api.stop()).toBe(0);
});

/** The mention of the test helper, with the agent's id as the API takes it. */
function publicMentions(mention: ReturnType<typeof mentionOf>) {
  const toAgent = <T extends { id: string }>(item: T) => ({ ...item, id: toPublicId("agent", item.id) });
  return { mentions: mention.mentions?.map(toAgent) ?? [], mentionSpans: mention.mentionSpans?.map(toAgent) ?? [] };
}

const CORE_TOKEN = "test-token-of-the-run-worker-0000000000";

/**
 * The Core faked at the network edge for the agent's search (#250): it answers every search with one chunk of
 * `dataSourceId`, and keeps the searches it received, with the trace they carried (#332).
 */
async function fakeCoreSearch(dataSourceId: string, chunk: { title: string; text: string }) {
  const searches: Array<{
    authorization: string | undefined;
    traceparent: string | string[] | undefined;
    tracestate: string | string[] | undefined;
    baggage: string | string[] | undefined;
    body: unknown;
  }> = [];
  const server = createHttpServer((request, response) => {
    let raw = "";
    request.on("data", (part) => {
      raw += part;
    });
    request.on("end", () => {
      const { authorization, traceparent, tracestate, baggage } = request.headers;
      searches.push({ authorization, traceparent, tracestate, baggage, body: JSON.parse(raw) });
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          chunks: [
            {
              text: chunk.text,
              score: 0.9,
              document_id: "page-launch-plan",
              data_source_id: toPublicId("dataSource", dataSourceId),
              title: chunk.title,
              source_url: "https://www.notion.so/acme/launch-plan",
              source_kind: "notion",
              chunk_offset: 0,
              updated_at_ms: 1_760_000_000_000,
              path: ["zzcanary-path"],
              // #307: the Core says what the document descends from; the whole data source is the Room's here.
              parents: ["page-launch-plan"],
            },
          ],
        }),
      );
    });
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  stops.push(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no TCP port");
  return { url: `http://127.0.0.1:${address.port}`, searches };
}

// fails if: a call of the agent's search leaves no span with the tool, its count of results and the run's id, its log
// line lacks them, its calls are not counted, or the query, a chunk or a title reaches the telemetry or the logs
// (#250, ADR-0014); or the span lacks the top-k of gpt-6-luna and the cut by time, or the place of the chunk reaches the
// telemetry (#319); 32 because #1254 names gpt-6-luna in RUN_SEARCH_TOP_K_BY_MODEL, not the 16 of an unnamed model
it("a search of the agent leaves a span, a log line and a count, never the query, a chunk nor a title", async () => {
  const query = "zzcanary-search-query";
  const { receiver, openai, api, deps, owner, roomId, startWorker, mention, runsDone, runIds, spansArrived } =
    await startStack(
      { kind: "tool_call", name: "search_library", args: { query, period: "1w" }, usage: { input: 100, output: 10 } },
      { kind: "reply", text: reply, usage: { input: 1000, output: 500 } },
    );
  const { dataSourceId } = await collectionInRoom(deps, owner, roomId, {
    name: "Launch",
    source: { name: "Acme Notion", kind: "notion" },
    documents: [],
  });
  const core = await fakeCoreSearch(dataSourceId, { title: "zzcanary-title", text: "zzcanary-chunk-text" });
  const worker = await startWorker({ CORE_URL: core.url, CORE_RUN_WORKER_TOKEN: CORE_TOKEN });

  expect(await mention(`@Atlas ${message}`)).toBe(201);
  await runsDone(1);
  await spansArrived({ "execute_tool search_library": 1 });
  expect(await api.stop()).toBe(0);
  expect(await worker.stop()).toBe(0);

  const [runId] = await runIds();
  const tool = receiver.spans.find((span) => span.name === "execute_tool search_library");
  expect(tool).toMatchObject({
    service: "agora-run-worker-test",
    attributes: {
      "gen_ai.operation.name": "execute_tool",
      "gen_ai.tool.name": "search_library",
      "agora.tool.result_count": 1,
      "agora.tool.top_k": 32,
      "agora.tool.time_cut": true,
      "agora.run.id": runId,
    },
  });
  expect(tool?.durationNanos).toBeGreaterThan(0);
  expect(worker.stdout.find((line) => line.msg === "run tool called")).toMatchObject({
    runId,
    tool: "search_library",
    resultCount: 1,
    outcome: "found",
  });
  const metrics = receiver.raw.filter((r) => r.path === "/v1/metrics").map((r) => r.body.toString("latin1"));
  expect(metrics.join("\n")).toContain("agora.run.tool.call.count");
  // The search did reach the Core with the worker's token, and the chunk did reach the model: the canaries are absent
  // from the telemetry because they were kept out of it.
  expect(core.searches.map((search) => search.authorization)).toEqual([`Bearer ${CORE_TOKEN}`]);
  expect(JSON.stringify(core.searches)).toContain(query);
  expect(JSON.stringify(openai.requests)).toContain("zzcanary-chunk-text");
  expect(JSON.stringify(openai.requests)).toContain("zzcanary-path");
  expect(JSON.stringify(core.searches)).toContain("updated_after_ms");
  expect(
    canariesIn(...receiver.raw.map((r) => r.body), receiver.spans, receiver.logs, worker.stdout, api.stdout),
  ).toEqual([]);
});

// fails if: a wait for another run leaves no span with how it ended, how long it waited and the run's id, no log line
// or no count; or the activity board, which names who asked, or a message reaches the telemetry or the logs (#385,
// ADR-0014)
it("a wait for another run leaves a span, a log line and a count, never the activity board nor a message", async () => {
  const { receiver, openai, api, deps, owner, roomId, startWorker, mention, runsDone, runIds, spansArrived } =
    await startStack({
      kind: "endless",
      piece: "Counting ",
    });
  const iris = await createAgent(deps, owner, {
    name: "Iris",
    description: "Writes summaries",
    instructions: "Answer in one sentence.",
    model: "gpt-6-luna",
  });
  if (!iris.ok) throw new Error(iris.error.code);
  const added = await addRoomAgent(deps, owner, { roomId, eventId: crypto.randomUUID(), agentId: iris.value.id });
  if (!added.ok) throw new Error(added.error.code);
  const worker = await startWorker({ RUN_WAIT_MAX_MS: "1500", RUN_WAIT_POLL_MS: "100" });

  // Atlas works without end; Iris, asked after it, waits for its run until the wait's limit, then replies.
  expect(await mention(`@Atlas ${message}`)).toBe(201);
  await expect.poll(() => openai.requests.length, { timeout: 30_000 }).toBe(1);
  const [atlasRun = ""] = await runIds();
  openai.willAnswer(
    { kind: "tool_call", name: "wait_for_run", args: { run: atlasRun }, usage: { input: 100, output: 10 } },
    { kind: "reply", text: reply, usage: { input: 1000, output: 500 } },
  );
  const text = `@Iris ${message}`;
  const span = { type: "agent" as const, id: iris.value.id };
  expect(await mention(text, {}, { mentions: [span], mentionSpans: [{ ...span, start: 0, end: 5 }] })).toBe(201);
  await runsDone(1);
  await env.client.workflow.getHandle(runWorkflowId(fromRunId(atlasRun))).cancel();
  await expect.poll(async () => (await runIds()).length, { timeout: 30_000 }).toBe(2);
  await expect
    .poll(
      async () => {
        const log = await listRoomEvents(deps, owner, { roomId, limit: 50 });
        return (
          log.ok && log.value.events.some((e) => e.type === "run.state_changed" && e.payload.status === "cancelled")
        );
      },
      { timeout: 30_000, interval: 250 },
    )
    .toBe(true);
  await spansArrived({ "execute_tool wait_for_run": 1 });
  expect(await api.stop()).toBe(0);
  expect(await worker.stop()).toBe(0);

  const [, irisRun] = await runIds();
  const wait = receiver.spans.find((each) => each.name === "execute_tool wait_for_run");
  expect(wait).toMatchObject({
    service: "agora-run-worker-test",
    attributes: {
      "gen_ai.operation.name": "execute_tool",
      "gen_ai.tool.name": "wait_for_run",
      "agora.tool.outcome": "timeout",
      "agora.tool.result_count": 0,
      "agora.run.id": irisRun,
    },
  });
  expect(wait?.attributes["agora.tool.waited_ms"]).toBeGreaterThanOrEqual(1_500);
  expect(worker.stdout.find((line) => line.msg === "run tool called")).toMatchObject({
    runId: irisRun,
    tool: "wait_for_run",
    waitedRunId: atlasRun,
    outcome: "timeout",
  });
  const metrics = receiver.raw.filter((r) => r.path === "/v1/metrics").map((r) => r.body.toString("latin1"));
  expect(metrics.join("\n")).toContain("agora.run.tool.call.count");
  // The board did reach Iris's model, naming who asked each run: the canaries are absent from the telemetry because
  // they were kept out of it.
  expect(JSON.stringify(openai.requests[1])).toContain("Activity board of this Room");
  expect(JSON.stringify(openai.requests[1])).toContain(person.name);
  expect(
    canariesIn(...receiver.raw.map((r) => r.body), receiver.spans, receiver.logs, worker.stdout, api.stdout),
  ).toEqual([]);
});

/** The run's id in the database, from the public one the telemetry carries. */
const fromRunId = (publicId: string) => publicId.slice("run_".length);

/** #384: the vault at the network edge, answering every read of a token with `token`, and keeping who asked. */
async function fakeVaultOf(token: string) {
  const reads: Array<string | undefined> = [];
  const server = createHttpServer((request, response) => {
    request.resume();
    request.on("end", () => {
      reads.push(request.headers.authorization);
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ access_token: token, access_token_expires_at_ms: null, grant: 1 }));
    });
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  stops.push(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no TCP port");
  return { url: `http://127.0.0.1:${address.port}`, reads };
}

const VAULT_TOKEN = "test-token-of-the-run-worker-in-the-vault-0";

// fails if: a call of an operation of a Tool leaves no span with its kind, Tool, operation, outcome and the run's id,
// no log line or no count; or its argument, its result or the Tool's token reaches the telemetry or the logs (#384,
// ADR-0014)
it("an operation of a Tool leaves a span, a log line and a count, never its argument, its result nor the token", async () => {
  const argument = "zzcanary-issue-argument";
  const toolToken = "lin_api_zzcanary-token";
  const linear = await startFakeLinearMcpServer(toolToken);
  stops.push(() => linear.close());
  const { receiver, openai, api, deps, owner, agentId, startWorker, mention, runsDone, runIds, spansArrived } =
    await startStack(
      { kind: "tool_call", name: "linear_acme__get_issue", args: { id: argument }, usage: { input: 100, output: 10 } },
      { kind: "reply", text: reply, usage: { input: 1000, output: 500 } },
    );
  const withLinear = { ...deps, toolServer: toolServerFor(linear) };
  const toolId = await linearTool(withLinear, owner, linear, { token: toolToken, read: ["get_issue"] });
  await giveAtlasTools(deps, owner, agentId, [toolId]);
  const vault = await fakeVaultOf(toolToken);
  const worker = await startWorker({
    NODE_ENV: "development",
    TOOL_SERVER_ALLOWED_HOSTS: linear.host,
    CREDENTIALS_URL: vault.url,
    CREDENTIALS_RUN_WORKER_TOKEN: VAULT_TOKEN,
  });

  expect(await mention(`@Atlas ${message}`)).toBe(201);
  await runsDone(1);
  await spansArrived({ "execute_tool mcp": 1 });
  expect(await api.stop()).toBe(0);
  expect(await worker.stop()).toBe(0);

  const [runId] = await runIds();
  expect(receiver.spans.find((span) => span.name === "execute_tool mcp")).toMatchObject({
    service: "agora-run-worker-test",
    attributes: {
      "gen_ai.tool.name": "mcp",
      "agora.tool.kind": "mcp",
      "agora.tool.id": toPublicId("tool", toolId),
      "agora.tool.operation": "get_issue",
      "agora.tool.outcome": "ok",
      "agora.run.id": runId,
    },
  });
  expect(worker.stdout.find((line) => line.msg === "run tool called")).toMatchObject({
    runId,
    tool: "mcp",
    toolId: toPublicId("tool", toolId),
    operation: "get_issue",
    outcome: "ok",
  });
  const metrics = receiver.raw.filter((r) => r.path === "/v1/metrics").map((r) => r.body.toString("latin1"));
  expect(metrics.join("\n")).toContain("agora.run.tool.call.count");
  // The read did reach the server with the account's token, read from the vault with the worker's own, and its result
  // did reach the model: the canaries are absent from the telemetry because they were kept out of it.
  expect(vault.reads).toEqual([`Bearer ${VAULT_TOKEN}`]);
  expect(linear.calls).toEqual([{ operation: "get_issue", args: { id: argument } }]);
  expect(JSON.stringify(openai.requests)).toContain(argument);
  expect(
    canariesIn(...receiver.raw.map((r) => r.body), receiver.spans, receiver.logs, worker.stdout, api.stdout),
  ).toEqual([]);
});

// fails if: a write's request, its decision or its action leaves no log line or no count, or an argument of the
// write, which the Room and the server did get, reaches the telemetry or the logs (#386, ADR-0014); or the notices of
// the request, of the decision and of the reply are not counted (#388)
it("a write's approval and its action leave log lines and counts, never an argument", async () => {
  const argument = "zzcanary-write-argument";
  const toolToken = "lin_api_zzcanary-token";
  const linear = await startFakeLinearMcpServer(toolToken);
  stops.push(() => linear.close());
  const { receiver, api, deps, owner, roomId, agentId, startWorker, mention, decide, runsDone } = await startStack(
    {
      kind: "tool_call",
      name: "linear_acme__create_issue",
      args: { title: argument, team: "ENG" },
      usage: { input: 100, output: 10 },
    },
    { kind: "reply", text: reply, usage: { input: 1000, output: 500 } },
  );
  const withLinear = { ...deps, toolServer: toolServerFor(linear) };
  const toolId = await linearTool(withLinear, owner, linear, { token: toolToken });
  await giveAtlasTools(deps, owner, agentId, [toolId]);
  const vault = await fakeVaultOf(toolToken);
  const worker = await startWorker({
    NODE_ENV: "development",
    TOOL_SERVER_ALLOWED_HOSTS: linear.host,
    CREDENTIALS_URL: vault.url,
    CREDENTIALS_RUN_WORKER_TOKEN: VAULT_TOKEN,
  });

  expect(await mention(`@Atlas ${message}`)).toBe(201);
  let approvalId: string | undefined;
  await expect
    .poll(
      async () => {
        const log = await listRoomEvents(deps, owner, { roomId, limit: 50 });
        const asked = log.ok ? log.value.events.find((e) => e.type === "approval.requested") : undefined;
        approvalId = asked?.type === "approval.requested" ? asked.payload.approvalId : undefined;
        return approvalId !== undefined;
      },
      { timeout: 30_000, interval: 250 },
    )
    .toBe(true);
  expect(await decide(approvalId ?? "", "approve")).toBe(204);
  await runsDone(1);
  expect(await api.stop()).toBe(0);
  expect(await worker.stop()).toBe(0);

  const ids = { approvalId: toPublicId("approval", approvalId ?? "") };
  expect(worker.stdout.find((line) => line.msg === "approval requested")).toMatchObject({
    ...ids,
    operation: "create_issue",
  });
  expect(api.stdout.find((line) => line.msg === "approval decided")).toMatchObject({ ...ids, decision: "approved" });
  expect(worker.stdout.find((line) => line.msg === "action executed")).toMatchObject({ ...ids, status: "executed" });
  const metrics = receiver.raw.filter((r) => r.path === "/v1/metrics").map((r) => r.body.toString("latin1"));
  expect(metrics.join("\n")).toContain("agora.approval.count");
  expect(metrics.join("\n")).toContain("agora.action.count");
  // #388: the notices of the request and of the reply, by the worker, and of the decision, by the API, by kind.
  const noticesBy = (service: string) =>
    metrics.filter((body) => body.includes(service) && body.includes("agora.attention.sent")).join("\n");
  expect(noticesBy("agora-run-worker")).toMatch(/agora\.attention\.kind[\s\S]{0,8}approval/);
  expect(noticesBy("agora-run-worker")).toMatch(/agora\.attention\.kind[\s\S]{0,8}run_end/);
  expect(noticesBy("agora-api")).toMatch(/agora\.attention\.kind[\s\S]{0,8}approval/);
  // The write did reach the server with its argument, which the Room shows: the canary is absent from the telemetry
  // because it was kept out of it.
  expect(linear.calls).toEqual([{ operation: "create_issue", args: { title: argument, team: "ENG" } }]);
  expect(
    canariesIn(...receiver.raw.map((r) => r.body), receiver.spans, receiver.logs, worker.stdout, api.stdout),
  ).toEqual([]);
});

// fails if: the Output Checker's verdict leaves no span with the verdict, the score, the latency and the run's id, no
// log line, or no count and latency; or the reply or a chunk, which the classifier did get, reaches the telemetry or
// the logs (#302, ADR-0014)
it("the Output Checker's verdict leaves a span, a log line and a count, never the reply nor a chunk", async () => {
  const { receiver, openai, api, deps, owner, roomId, startWorker, mention, runsDone, runIds, spansArrived } =
    await startStack(
      {
        kind: "tool_call",
        name: "search_library",
        args: { query: "when do we ship" },
        usage: { input: 100, output: 10 },
      },
      { kind: "citing_reply", text: reply, usage: { input: 1000, output: 500 } },
      { kind: "json", text: '{"verdict":"unsupported","score":0.3}' },
    );
  const { dataSourceId } = await collectionInRoom(deps, owner, roomId, {
    name: "Launch",
    source: { name: "Acme Notion", kind: "notion" },
    documents: [],
  });
  const core = await fakeCoreSearch(dataSourceId, { title: "Launch plan", text: "zzcanary-chunk-text" });
  const worker = await startWorker({
    CORE_URL: core.url,
    CORE_RUN_WORKER_TOKEN: CORE_TOKEN,
    OUTPUT_CHECKER_MODEL: "gpt-6-luna",
  });

  expect(await mention(`@Atlas ${message}`)).toBe(201);
  await runsDone(1);
  const [runId = ""] = await runIds();
  await expect
    .poll(() => listOutputChecks(deps, owner, { runId: runId.replace(/^run_/, "") }), { timeout: 30_000 })
    .toEqual([{ type: "output_check.flagged", score: 0.3, latencyMs: expect.any(Number), reason: null }]);
  await spansArrived({ output_check: 1 });
  expect(await api.stop()).toBe(0);
  expect(await worker.stop()).toBe(0);

  const span = receiver.spans.find((s) => s.name === "output_check");
  expect(span).toMatchObject({
    service: "agora-run-worker-test",
    attributes: {
      "agora.output_check.verdict": "flagged",
      "agora.output_check.score": 0.3,
      "agora.output_check.latency_ms": expect.any(Number),
      "agora.run.id": runId,
    },
  });
  expect(worker.stdout.find((line) => line.msg === "output check recorded")).toMatchObject({
    runId,
    type: "output_check.flagged",
    score: 0.3,
    recorded: true,
  });
  const metrics = receiver.raw.filter((r) => r.path === "/v1/metrics").map((r) => r.body.toString("latin1"));
  expect(metrics.join("\n")).toContain("agora.output_check.count");
  expect(metrics.join("\n")).toContain("agora.output_check.duration");
  // The classifier got the model's own key, the reply and the chunk: the canaries are absent from the telemetry
  // because they were kept out of it.
  const checked = openai.requests.at(-1);
  expect(checked?.authorization).toBe("Bearer test-key");
  expect(checked?.body).toMatchObject({ model: "gpt-6-luna" });
  expect(JSON.stringify(checked?.body)).toContain(reply);
  expect(JSON.stringify(checked?.body)).toContain("zzcanary-chunk-text");
  expect(
    canariesIn(...receiver.raw.map((r) => r.body), receiver.spans, receiver.logs, worker.stdout, api.stdout),
  ).toEqual([]);
});

// fails if: the agent's search reaches the Core without the trace of the tool's span or without the run's id, so the
// Core's spans would open in a trace of their own, outside the run (#332, ADR-0038)
it("the agent's search carries to the Core the tool's span as the parent and the run's id", async () => {
  const { receiver, api, deps, owner, roomId, startWorker, mention, runsDone, runIds, spansArrived } = await startStack(
    { kind: "tool_call", name: "search_library", args: { query: "launch" }, usage: { input: 100, output: 10 } },
    { kind: "reply", text: reply, usage: { input: 1000, output: 500 } },
  );
  const { dataSourceId } = await collectionInRoom(deps, owner, roomId, {
    name: "Launch",
    source: { name: "Acme Notion", kind: "notion" },
    documents: [],
  });
  const core = await fakeCoreSearch(dataSourceId, { title: "Launch plan", text: "The launch is in May." });
  const worker = await startWorker({ CORE_URL: core.url, CORE_RUN_WORKER_TOKEN: CORE_TOKEN });

  expect(await mention(`@Atlas ${message}`)).toBe(201);
  await runsDone(1);
  await spansArrived({ "execute_tool search_library": 1 });
  expect(await api.stop()).toBe(0);
  expect(await worker.stop()).toBe(0);

  const [runId] = await runIds();
  const tool = receiver.spans.find((span) => span.name === "execute_tool search_library");
  expect(core.searches.map(({ traceparent, baggage }) => ({ traceparent, baggage }))).toEqual([
    { traceparent: `00-${tool?.traceId}-${tool?.spanId}-01`, baggage: `agora.run.id=${runId}` },
  ]);
});

// fails if: a `tracestate`, `traceparent` or `baggage` sent to the API reaches the run's spans or logs, raw or decoded,
// the standard outputs or the Core; or the run no longer goes from the API's request to the Core's call in one trace
// with the run's id (#360, #332, ADR-0014)
it("a tracestate sent with a mention reaches neither the telemetry nor the Core, and the run stays one trace", async () => {
  const { receiver, api, deps, owner, roomId, startWorker, mention, runsDone, runIds, spansArrived } = await startStack(
    { kind: "tool_call", name: "search_library", args: { query: "launch" }, usage: { input: 100, output: 10 } },
    { kind: "reply", text: reply, usage: { input: 1000, output: 500 } },
  );
  const { dataSourceId } = await collectionInRoom(deps, owner, roomId, {
    name: "Launch",
    source: { name: "Acme Notion", kind: "notion" },
    documents: [],
  });
  const core = await fakeCoreSearch(dataSourceId, { title: "Launch plan", text: "The launch is in May." });
  const worker = await startWorker({ CORE_URL: core.url, CORE_RUN_WORKER_TOKEN: CORE_TOKEN });
  const caller = "0af7651916cd43dd8448eb211c80319c";

  const status = await mention("@Atlas when is the launch?", {
    traceparent: `00-${caller}-b7ad6b7169203331-01`,
    tracestate: "broken=zzcanary-tracestate,=",
    baggage: "user.email=zzcanary-baggage",
  });
  expect(status).toBe(201);
  await runsDone(1);
  await spansArrived({ [REQUEST_SPAN]: 1, "execute_tool search_library": 1 });
  expect(await api.stop()).toBe(0);
  expect(await worker.stop()).toBe(0);

  const [runId] = await runIds();
  const request = receiver.spans.find((span) => span.kind === SERVER && span.name === REQUEST_SPAN);
  const tool = receiver.spans.find((span) => span.name === "execute_tool search_library");
  expect(request?.traceId).not.toBe(caller);
  expect(tool).toMatchObject({ traceId: request?.traceId, attributes: { "agora.run.id": runId } });
  expect(core.searches.map(({ traceparent, tracestate, baggage }) => ({ traceparent, tracestate, baggage }))).toEqual([
    {
      traceparent: `00-${request?.traceId}-${tool?.spanId}-01`,
      tracestate: undefined,
      baggage: `agora.run.id=${runId}`,
    },
  ]);
  const everything = [
    ...receiver.raw.map((r) => r.body.toString("latin1")),
    JSON.stringify([worker.stdout, api.stdout]),
  ].join("\n");
  expect(everything).not.toContain("zzcanary");
  expect(everything).not.toContain(caller);
});
