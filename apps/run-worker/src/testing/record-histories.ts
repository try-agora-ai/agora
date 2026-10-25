// Records the histories `replay.wf.test.ts` replays (#22): the workflows of a run as they are now, run once with
// Temporal's OpenTelemetry interceptors (the trace in the headers, as in production) and once without them. Run it
// again, and commit what it writes, when a change to a workflow is meant to change its history: the replay test
// proves that the histories recorded before still replay. The activities are fakes with the real ones' types: a
// replay never runs an activity, it reads its result from the history.
//
// Usage, from apps/run-worker: bun run histories:record
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  ENQUEUE_RUN_SIGNAL,
  ROOM_SCHEDULE_WORKFLOW,
  RUN_TASK_QUEUE,
  type RunRequest,
  roomScheduleWorkflowId,
  runWorkflowId,
} from "@agora/contracts";
import { shutdownTelemetry, startTelemetry, workflowSpans } from "@agora/telemetry";
import { Context } from "@temporalio/activity";
import { Client } from "@temporalio/client";
import { ApplicationFailure } from "@temporalio/common";
import { historyToJSON } from "@temporalio/common/lib/proto-utils.js";
import { OpenTelemetryWorkflowClientInterceptor } from "@temporalio/interceptors-opentelemetry-v2/lib/client/index.js";
import {
  makeWorkflowExporter,
  OpenTelemetryActivityInboundInterceptor,
} from "@temporalio/interceptors-opentelemetry-v2/lib/worker/index.js";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import type { RunActivities } from "../activities/index.ts";
import { loadConfig } from "../config.ts";
import { workflowInterceptorModules, workflowsPath } from "../worker.ts";
import { MODEL_REFUSED } from "../workflows/model-failure.ts";

const HISTORIES_DIR = fileURLToPath(new URL("../workflows/histories/", import.meta.url));

/** How each recorded run ends: the model's turn the fake activity hands to the workflow. */
const SCENARIOS = {
  posted: { kind: "reply" },
  // #302: a reply that cites a chunk of the agent's search, which the Output Checker scores after the post.
  "posted-cited": { kind: "reply", cited: true },
  "limit-reached": { kind: "limit_reached", limit: "step_limit" },
  "requester-lost-access": { kind: "ended", outcome: "requester_lost_access" },
  "model-refused": { kind: "refused" },
  // #37: the workflow cancelled during the model's turn, after the agent wrote a little.
  cancelled: { kind: "cancelled" },
  // #305: the Room's permissions changed before a tool in the first generation and before the post of the second;
  // the third is posted.
  "permissions-redone": { kind: "redone", changes: 2 },
  // #305: they changed at every post, past the redos: the run ends failed with nothing posted.
  "permissions-changed": { kind: "redone", changes: Number.POSITIVE_INFINITY },
  // #308: the reply cited a document outside the Room's slices at every post, past the redos: the run ends failed
  // with `held_by_gate`, nothing posted.
  "citation-held": { kind: "cited-outside" },
} as const;
type Scenario = keyof typeof SCENARIOS;

const IDENTITY = "agora-histories";

// #302: with the Output Checker on, so a reply posted with sources is scored.
const settings = loadConfig({
  API_DATABASE_URL: "unused",
  REDIS_URL: "unused",
  OPENAI_API_KEY: "unused",
  OUTPUT_CHECKER_MODEL: "gpt-4.1-mini",
}).run;

/** The chunk the reply of `posted-cited` cites. */
const SOURCE = {
  ref: "k3x",
  sourceKind: "notion",
  title: "Launch plan",
  sourceUrl: "https://www.notion.so/acme/launch-plan",
  fileId: null,
  snippet: "We ship on Friday.",
  documentId: "page-launch-plan",
  dataSourceId: "0199e5c2-0000-7000-8000-000000000999",
} as const;

/**
 * The ids of one recording: fixed, so the files keep their names; a mode apart from the other. #383: one Room for each
 * mode, whose schedule starts every run of it.
 */
function requestOf(mode: number, scenario: number): RunRequest {
  const id = (kind: number) => `0199e5c2-0000-7000-8000-${String(kind * 100 + mode * 10 + scenario).padStart(12, "0")}`;
  return {
    runId: id(1),
    roomId: `0199e5c2-0000-7000-8000-${String(200 + mode * 10).padStart(12, "0")}`,
    agentId: id(5),
    workspaceId: id(3),
    requestedBy: id(4),
    role: "owner",
  };
}

function fakeActivities(scenarioOf: Map<string, Scenario>): RunActivities {
  // #305: how many generations and posts each run made so far, for the scenarios whose permissions change.
  const generations = new Map<string, number>();
  const posts = new Map<string, number>();
  const count = (counts: Map<string, number>, runId: string) => {
    const made = (counts.get(runId) ?? 0) + 1;
    counts.set(runId, made);
    return made;
  };
  return {
    runSettings: async () => ({ ...settings }),
    markRunWorking: async () => undefined,
    generateReply: async (request) => {
      const scenario = SCENARIOS[scenarioOf.get(request.runId) ?? "posted"];
      if (scenario.kind === "refused") throw ApplicationFailure.nonRetryable("refused", MODEL_REFUSED);
      if (scenario.kind === "cancelled") return untilCancelled();
      // #305: the first generation of a run whose permissions change is stopped before a tool.
      if (scenario.kind === "redone" && count(generations, request.runId) === 1) {
        return { kind: "permissions_changed" };
      }
      if (scenario.kind !== "reply" && scenario.kind !== "redone" && scenario.kind !== "cited-outside") return scenario;
      const usage = {
        inputTokens: 1000,
        outputTokens: 500,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 1500,
      };
      const reply = {
        kind: "reply",
        text: "Friday.",
        usage: { known: true, ...usage, costUsd: 0.006 },
        cost: { microUsd: 6000, complete: true },
      } as const;
      const cites = "cited" in scenario || scenario.kind === "cited-outside";
      return cites ? { ...reply, text: "Friday :cite[k3x].", sources: [{ ...SOURCE }] } : reply;
    },
    postReply: async () => ({ outcome: "posted" }),
    beginGeneration: async () => ({ permissionsVersion: 1 }),
    beginRedoneGeneration: async () => ({ permissionsVersion: 1 }),
    postGatedReplyV3: async (request) => {
      const scenario = SCENARIOS[scenarioOf.get(request.runId) ?? "posted"];
      if (scenario.kind === "cited-outside") return { redo: "citation_outside_room" };
      const changes = scenario.kind === "redone" ? scenario.changes - 1 : 0;
      return count(posts, request.runId) <= changes ? { redo: "permissions_changed" } : { outcome: "posted" };
    },
    // Only a run started before `postGatedReplyV3` schedules these, and none is recorded here.
    postGatedReplyV2: async () => {
      throw new Error("A run recorded now posts through postGatedReplyV3");
    },
    postGatedReply: async () => {
      throw new Error("A run recorded now posts through postGatedReplyV3");
    },
    endCancelledRun: async () => ({ outcome: "partial_posted" }),
    endRun: async (_request, outcome) => ({ outcome }),
    checkReply: async () => undefined,
  };
}

/** The model's turn writing until its workflow cancels it: the heartbeat is how the cancellation reaches it. */
async function untilCancelled() {
  const context = Context.current();
  while (!context.cancellationSignal.aborted) {
    context.heartbeat();
    await context.sleep(100).catch(() => undefined);
  }
  return {
    kind: "cancelled",
    text: "Fri",
    usage: { known: false },
    cost: { microUsd: 0, complete: false },
  } as const;
}

/** Cancels the run's workflow once its model's turn has sent a heartbeat: a cancellation reaches it only then. */
async function cancelWhenWriting(client: Client, workflowId: string) {
  const handle = client.workflow.getHandle(workflowId);
  for (;;) {
    const described = await handle.describe().catch(() => undefined);
    if (described?.raw.pendingActivities?.[0]?.lastHeartbeatTime) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await handle.cancel();
}

const withoutStacks = (key: string, value: unknown) => (key === "stackTrace" ? "" : value);

type Mode = "with-interceptors" | "without-interceptors";

/** A worker and a client of `env` with the activities `fakeActivities` gives `scenarioOf`, traced or not as `mode`. */
async function connect(env: TestWorkflowEnvironment, mode: Mode, scenarioOf: Map<string, Scenario>) {
  const traced = mode === "with-interceptors";
  const worker = await Worker.create({
    connection: env.nativeConnection,
    namespace: env.namespace ?? "default",
    taskQueue: RUN_TASK_QUEUE,
    // Not the default `pid@host`: the files are committed, and the machine's name has no place in them.
    identity: IDENTITY,
    workflowsPath,
    activities: fakeActivities(scenarioOf),
    ...(traced
      ? {
          interceptors: {
            workflowModules: workflowInterceptorModules,
            activity: [(context) => ({ inbound: new OpenTelemetryActivityInboundInterceptor(context) })],
          },
          sinks: { exporter: makeWorkflowExporter(workflowSpans().processor, workflowSpans().resource) },
        }
      : {}),
  });
  const client = new Client({
    connection: env.connection,
    namespace: env.namespace ?? "default",
    identity: IDENTITY,
    ...(traced ? { interceptors: { workflow: [new OpenTelemetryWorkflowClientInterceptor()] } } : {}),
  });
  return { worker, client };
}

/** Writes the history of `workflowId` (its last execution, or `runId`) to `<dir><file>.json`. */
async function write(client: Client, dir: string, file: string, workflowId: string, runId?: string) {
  const history = await client.workflow.getHandle(workflowId, runId).fetchHistory();
  // A failure's stack holds the paths of this machine; a replay never reads it.
  const json = JSON.stringify(JSON.parse(historyToJSON(history), withoutStacks), null, 2);
  writeFileSync(`${dir}${file}.json`, `${json}\n`);
}

async function record(env: TestWorkflowEnvironment, mode: Mode) {
  const names: Scenario[] = [
    "posted",
    "limit-reached",
    "requester-lost-access",
    "model-refused",
    "cancelled",
    "permissions-redone",
    "permissions-changed",
    "posted-cited",
    "citation-held",
  ];
  const requests = names.map((name, index) => ({
    name,
    request: requestOf(mode === "with-interceptors" ? 1 : 2, index),
  }));
  const { worker, client } = await connect(
    env,
    mode,
    new Map(requests.map(({ name, request }) => [request.runId, name])),
  );
  const [first] = requests;
  if (!first) throw new Error("no scenario");
  const scheduleId = roomScheduleWorkflowId(first.request.roomId);
  await worker.runUntil(async () => {
    for (const { request } of requests) {
      await client.workflow.signalWithStart(ROOM_SCHEDULE_WORKFLOW, {
        workflowId: scheduleId,
        taskQueue: RUN_TASK_QUEUE,
        args: [],
        signal: ENQUEUE_RUN_SIGNAL,
        signalArgs: [request],
      });
    }
    for (const { name, request } of requests) {
      if (name === "cancelled") await cancelWhenWriting(client, runWorkflowId(request.runId));
    }
    await client.workflow.getHandle(scheduleId).result();
    for (const { name, request } of requests) {
      const ended = client.workflow.getHandle(runWorkflowId(request.runId)).result();
      // A cancelled workflow fails with the cancellation, as it was asked to.
      await (name === "cancelled" ? ended.catch(() => undefined) : ended);
    }
  });
  const dir = `${HISTORIES_DIR}${mode}/`;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  await write(client, dir, "room-schedule", scheduleId);
  for (const { name, request } of requests) await write(client, dir, `agent-run-${name}`, runWorkflowId(request.runId));
}

/**
 * #196, #383: the schedule continuing as new with runs still waiting, on a server that suggests it after every event.
 * Three runs of the same agent wait in its first task; the second execution starts with one of them working and two
 * waiting, and is the one recorded.
 */
async function recordContinued(env: TestWorkflowEnvironment, mode: Mode) {
  const [first, ...others] = [5, 6, 7].map((index) => requestOf(mode === "with-interceptors" ? 1 : 2, index));
  if (!first) throw new Error("no request");
  const requests = [first, ...others.map((request) => ({ ...request, agentId: first.agentId }))];
  const { worker, client } = await connect(env, mode, new Map());
  const scheduleId = roomScheduleWorkflowId(first.roomId);
  let firstRunId: string | undefined;
  for (const request of requests) {
    const handle = await client.workflow.signalWithStart(ROOM_SCHEDULE_WORKFLOW, {
      workflowId: scheduleId,
      taskQueue: RUN_TASK_QUEUE,
      args: [],
      signal: ENQUEUE_RUN_SIGNAL,
      signalArgs: [request],
    });
    firstRunId ??= handle.signaledRunId;
  }
  await worker.runUntil(async () => {
    for (const request of requests) {
      const run = client.workflow.getHandle(runWorkflowId(request.runId));
      while (
        !(await run.describe().then(
          () => true,
          () => false,
        ))
      ) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      await run.result();
    }
    // With nothing left to run, the schedule ends; a worker runs its last task.
    await client.workflow.getHandle(scheduleId).result();
  });
  const events = (await client.workflow.getHandle(scheduleId, firstRunId).fetchHistory()).events ?? [];
  const second = events.at(-1)?.workflowExecutionContinuedAsNewEventAttributes?.newExecutionRunId ?? undefined;
  if (!second) throw new Error("the schedule did not continue as new");
  await write(client, `${HISTORIES_DIR}${mode}/`, "room-schedule-continued", scheduleId, second);
}

// With a tracer provider, the client's interceptor has a span to put in the headers, as the API's request does.
startTelemetry({ serviceName: "agora-histories" });
const env = await TestWorkflowEnvironment.createLocal();
const continuing = await TestWorkflowEnvironment.createLocal({
  server: { extraArgs: ["--dynamic-config-value", "limit.historyCount.suggestContinueAsNew=1"] },
});
try {
  for (const mode of ["with-interceptors", "without-interceptors"] as const) {
    await record(env, mode);
    await recordContinued(continuing, mode);
  }
} finally {
  await continuing.teardown();
  await env.teardown();
  await shutdownTelemetry(1_000);
}
process.exit(0);
