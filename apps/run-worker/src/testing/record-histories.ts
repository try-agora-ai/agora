// Records the histories `replay.wf.test.ts` replays (#22): the workflows of a run as they are now, run once with
// Temporal's OpenTelemetry interceptors (the trace in the headers, as in production) and once without them. Run it
// again, and commit what it writes, when a change to a workflow is meant to change its history: the replay test
// proves that the histories recorded before still replay. The activities are fakes with the real ones' types: a
// replay never runs an activity, it reads its result from the history.
//
// Usage, from apps/run-worker: bun run histories:record [output-directory]
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  APPROVAL_DECIDED_SIGNAL,
  ENQUEUE_RUN_SIGNAL,
  ROOM_SCHEDULE_WORKFLOW,
  RUN_PARKED_SIGNAL,
  RUN_TASK_QUEUE,
  RUN_WORKFLOW,
  type RunRequest,
  roomScheduleWorkflowId,
  runWorkflowId,
  SCHEDULED_RUNS_QUERY,
  SLOT_GRANTED_SIGNAL,
  STOP_RUN_SIGNAL,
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
import { temporalExecutable } from "../../../../tests/config.ts";
import type { RunActivities } from "../activities/index.ts";
import { loadConfig, type RunSettings } from "../config.ts";
import { workflowInterceptorModules, workflowsPath } from "../worker.ts";
import { MODEL_REFUSED } from "../workflows/model-failure.ts";
import { RUN_REMOVED_FROM_QUEUE } from "../workflows/run-stop.ts";
import type { ScheduleState } from "../workflows/scheduled-runs.ts";

const HISTORIES_DIR =
  process.argv[2] === undefined
    ? fileURLToPath(new URL("../workflows/histories/", import.meta.url))
    : `${resolve(process.argv[2])}/`;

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
  // #386: the reply pauses on a write, the Room approves it, the action runs and the reply goes on.
  approved: { kind: "approval", refusals: 0 },
  // #386, the review's first round: the gate refuses the first request; the redone generation asks again, and that
  // one is approved.
  "approved-after-refusal": { kind: "approval", refusals: 1 },
  // #387: a person stops the run during the model's turn; it ends with nothing posted.
  stopped: { kind: "stopped" },
  // #387: a person removed the run from the queue before its schedule started it; it never works.
  removed: { kind: "removed" },
  // #387: the reply pauses on a write, and a person stops the run while it waits for the decision.
  "stopped-awaiting": { kind: "approval", refusals: 0 },
} as const;
type Scenario = keyof typeof SCENARIOS;

const IDENTITY = "agora-histories";

// #302: with the Output Checker on, so a reply posted with sources is scored.
const settings = loadConfig({
  API_DATABASE_URL: "unused",
  REDIS_URL: "unused",
  OPENAI_API_KEY: "unused",
  SIGN_UP: "invite",
  OUTPUT_CHECKER_MODEL: "gpt-4.1",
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

/** #386: the Tool of the approval scenarios, and each run's approval: fixed, as the other ids. */
const TOOL_ID = "0199e5c2-0000-7000-8000-000000000998";
const approvalOf = (request: RunRequest) => request.runId.replace("-7000-8000-", "-7000-8006-");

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

function fakeActivities(scenarioOf: Map<string, Scenario>, overrides: Partial<RunSettings> = {}): RunActivities {
  // #305: how many generations and posts each run made so far, for the scenarios whose permissions change.
  const generations = new Map<string, number>();
  const posts = new Map<string, number>();
  const count = (counts: Map<string, number>, runId: string) => {
    const made = (counts.get(runId) ?? 0) + 1;
    counts.set(runId, made);
    return made;
  };
  const requests = new Map<string, number>();
  const activities: RunActivities = {
    generateReplyV3: (request, options) => activities.generateReplyV2(request, options),
    // ADR-0072: V3 forwards to the same typed fake; only approval scenarios pause on a write.
    generateReplyV2: async (request, options) => {
      const scenario = SCENARIOS[scenarioOf.get(request.runId) ?? "posted"];
      if (scenario.kind !== "approval" || options.resume !== undefined) {
        return activities.generateReply(request, options);
      }
      return {
        kind: "approval_needed",
        transcript: { messages: [], pausedCallId: "call_1" },
        action: { toolId: TOOL_ID, toolName: "Linear", operation: "create_issue", args: { title: "Safari" } },
        sources: [],
        cost: { microUsd: 0, complete: true },
      };
    },
    requestApproval: async (request) => {
      const scenario = SCENARIOS[scenarioOf.get(request.runId) ?? "posted"];
      if (scenario.kind !== "approval") throw new Error("A run that asks no approval asked one");
      if (count(requests, request.runId) <= scenario.refusals) return { redo: "permissions_changed" };
      return { approvalId: approvalOf(request) };
    },
    resumeAfterDecision: async () => ({ decision: "approved" }),
    executeAction: async () => ({ status: "executed", result: "Created ENG-2." }),
    interruptAction: async () => ({ status: "interrupted", result: "Interrupted." }),
    endStoppedRun: async () => ({ outcome: "stopped" }),
    runSettings: async () => ({ ...settings, ...overrides }),
    markRunWorking: async (request) => {
      if (scenarioOf.get(request.runId) !== "removed") return;
      throw ApplicationFailure.nonRetryable("The run was removed from the queue", RUN_REMOVED_FROM_QUEUE);
    },
    generateReply: async (request) => {
      const scenario = SCENARIOS[scenarioOf.get(request.runId) ?? "posted"];
      if (scenario.kind === "refused") throw ApplicationFailure.nonRetryable("refused", MODEL_REFUSED);
      if (scenario.kind === "cancelled" || scenario.kind === "stopped") return untilCancelled();
      // #305: the first generation of a run whose permissions change is stopped before a tool.
      if (scenario.kind === "redone" && count(generations, request.runId) === 1) {
        return { kind: "permissions_changed" };
      }
      if (scenario.kind === "limit_reached" || scenario.kind === "ended") return scenario;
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
  return activities;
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

/** Resolves once the run's model's turn has sent a heartbeat: a cancellation or a termination reaches it only then. */
async function untilWriting(client: Client, workflowId: string) {
  const handle = client.workflow.getHandle(workflowId);
  for (;;) {
    const described = await handle.describe().catch(() => undefined);
    if (described?.raw.pendingActivities?.[0]?.lastHeartbeatTime) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** Cancels the run's workflow once its model's turn is writing. */
async function cancelWhenWriting(client: Client, workflowId: string) {
  await untilWriting(client, workflowId);
  await client.workflow.getHandle(workflowId).cancel();
}

/** Resolves once the run's workflow was started. */
async function untilStarted(client: Client, workflowId: string) {
  const handle = client.workflow.getHandle(workflowId);
  while (
    !(await handle.describe().then(
      () => true,
      () => false,
    ))
  ) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

const withoutStacks = (key: string, value: unknown) => (key === "stackTrace" ? "" : value);

type Mode = "with-interceptors" | "without-interceptors";

/** A worker and a client of `env` with the activities `fakeActivities` gives `scenarioOf`, traced or not as `mode`. */
async function connect(
  env: TestWorkflowEnvironment,
  mode: Mode,
  scenarioOf: Map<string, Scenario>,
  overrides: Partial<RunSettings> = {},
) {
  const traced = mode === "with-interceptors";
  const worker = await Worker.create({
    connection: env.nativeConnection,
    namespace: env.namespace ?? "default",
    taskQueue: RUN_TASK_QUEUE,
    // Not the default `pid@host`: the files are committed, and the machine's name has no place in them.
    identity: IDENTITY,
    workflowsPath,
    activities: fakeActivities(scenarioOf, overrides),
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
    "stopped",
    "removed",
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
      if (name === "stopped") {
        await untilWriting(client, runWorkflowId(request.runId));
        await client.workflow.getHandle(runWorkflowId(request.runId)).signal(STOP_RUN_SIGNAL);
      }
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
      await untilStarted(client, runWorkflowId(request.runId));
      await client.workflow.getHandle(runWorkflowId(request.runId)).result();
    }
    // With nothing left to run, the schedule ends; a worker runs its last task.
    await client.workflow.getHandle(scheduleId).result();
  });
  const events = (await client.workflow.getHandle(scheduleId, firstRunId).fetchHistory()).events ?? [];
  const second = events.at(-1)?.workflowExecutionContinuedAsNewEventAttributes?.newExecutionRunId ?? undefined;
  if (!second) throw new Error("the schedule did not continue as new");
  await write(client, `${HISTORIES_DIR}${mode}/`, "room-schedule-continued", scheduleId, second);
}

/** Whether the schedule continued as new from `firstRunId` and its current execution has done its first task. */
async function continuedAndWaiting(client: Client, scheduleId: string, firstRunId: string): Promise<boolean> {
  const current = client.workflow.getHandle(scheduleId);
  if ((await current.describe()).runId === firstRunId) return false;
  const events = (await current.fetchHistory()).events ?? [];
  return events.some((event) => event.workflowTaskCompletedEventAttributes);
}

/**
 * #383: the schedule continued as new with a run working, which `end` stops; the second execution is the one recorded,
 * as `file`. `next`, a run of the same agent, is sent before the schedule starts or, `later`, once it continued as new
 * with nothing waiting. A cancelled run tells the schedule it ended; a terminated one does not, and only the schedule's
 * check finds it closed.
 */
async function recordHeld(
  env: TestWorkflowEnvironment,
  mode: Mode,
  { file, index, end, later = false }: { file: string; index: number; end: "cancel" | "terminate"; later?: boolean },
  overrides: Partial<RunSettings> = {},
) {
  // A Room of its own, apart from the other recordings'.
  const held = requestOf(index, 0);
  const next = { ...requestOf(index, 1), agentId: held.agentId };
  // The held run writes until it is stopped, as the cancelled one does.
  const { worker, client } = await connect(env, mode, new Map([[held.runId, "cancelled"]]), overrides);
  const scheduleId = roomScheduleWorkflowId(held.roomId);
  const enqueue = (request: RunRequest) =>
    client.workflow.signalWithStart(ROOM_SCHEDULE_WORKFLOW, {
      workflowId: scheduleId,
      taskQueue: RUN_TASK_QUEUE,
      args: [],
      signal: ENQUEUE_RUN_SIGNAL,
      signalArgs: [request],
    });
  const firstRunId = (await enqueue(held)).signaledRunId;
  if (!later) await enqueue(next);
  await worker.runUntil(async () => {
    await untilWriting(client, runWorkflowId(held.runId));
    // The execution that started the held run is gone: the run is no child of the current one. Once the new one has
    // done its first task, it waits: a run sent then wakes no timer of the code before the second round.
    while (!(await continuedAndWaiting(client, scheduleId, firstRunId))) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (later) {
      await enqueue(next);
      // ADR-0034: the schedule answers the sweep with the runs it holds; once it lists the next, it has seen it.
      while (
        !(await client.workflow.getHandle(scheduleId).query<string[]>(SCHEDULED_RUNS_QUERY)).includes(next.runId)
      ) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    const run = client.workflow.getHandle(runWorkflowId(held.runId));
    await (end === "cancel" ? run.cancel() : run.terminate());
    await untilStarted(client, runWorkflowId(next.runId));
    await client.workflow.getHandle(runWorkflowId(next.runId)).result();
    await client.workflow.getHandle(scheduleId).result();
  });
  const events = (await client.workflow.getHandle(scheduleId, firstRunId).fetchHistory()).events ?? [];
  const second = events.at(-1)?.workflowExecutionContinuedAsNewEventAttributes?.newExecutionRunId ?? undefined;
  if (!second) throw new Error("the schedule did not continue as new");
  await write(client, `${HISTORIES_DIR}${mode}/`, file, scheduleId, second);
}

/**
 * #383, the review's third round: a schedule holding a run it does not hear ending, as one continued as new does, and
 * the next run of its agent waiting; a run of another agent sent while it waits for its check wakes it, and the run held
 * is terminated after. Started with that state on a server that does not suggest continuing as new, so the wait that
 * follows the wake is in the same execution.
 */
async function recordWoken(env: TestWorkflowEnvironment, mode: Mode, index: number) {
  const held = requestOf(index, 0);
  const next = { ...requestOf(index, 1), agentId: held.agentId };
  const other = requestOf(index, 2);
  const { worker, client } = await connect(env, mode, new Map([[held.runId, "cancelled"]]), {
    roomScheduleCheckMs: 1_500,
  });
  const scheduleId = roomScheduleWorkflowId(held.roomId);
  await worker.runUntil(async () => {
    // Started by no schedule: the one recorded holds it only by its state.
    await client.workflow.start(RUN_WORKFLOW, {
      workflowId: runWorkflowId(held.runId),
      taskQueue: RUN_TASK_QUEUE,
      args: [held],
    });
    await untilWriting(client, runWorkflowId(held.runId));
    const state: ScheduleState = {
      waiting: [{ request: next }],
      resuming: [],
      active: [{ runId: held.runId, agentId: held.agentId }],
      parked: [],
    };
    const schedule = await client.workflow.start(ROOM_SCHEDULE_WORKFLOW, {
      workflowId: scheduleId,
      taskQueue: RUN_TASK_QUEUE,
      args: [state],
    });
    while (
      !((await schedule.fetchHistory()).events ?? []).some((event) => event.workflowTaskCompletedEventAttributes)
    ) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    await client.workflow.signalWithStart(ROOM_SCHEDULE_WORKFLOW, {
      workflowId: scheduleId,
      taskQueue: RUN_TASK_QUEUE,
      args: [],
      signal: ENQUEUE_RUN_SIGNAL,
      signalArgs: [other],
    });
    await untilStarted(client, runWorkflowId(other.runId));
    await client.workflow.getHandle(runWorkflowId(other.runId)).result();
    await client.workflow.getHandle(runWorkflowId(held.runId)).terminate();
    await untilStarted(client, runWorkflowId(next.runId));
    await client.workflow.getHandle(runWorkflowId(next.runId)).result();
    await schedule.result();
  });
  await write(client, `${HISTORIES_DIR}${mode}/`, "room-schedule-woken", scheduleId);
}

/**
 * #386: two runs of two agents in one Room, each pausing on a write the Room approves; the second's first request is
 * refused by the gate. Each run is told its decision once it asked, and the schedule gives its place back. A run that
 * does not go on once it has it (the review's first round of #447) is cancelled.
 */
async function recordApprovals(env: TestWorkflowEnvironment, mode: Mode, index: number) {
  const names = ["approved", "approved-after-refusal", "stopped-awaiting"] as const;
  const runs = names.map((name, scenario) => ({ name, request: requestOf(index, scenario) }));
  const { worker, client } = await connect(env, mode, new Map(runs.map(({ name, request }) => [request.runId, name])), {
    roomScheduleCheckMs: 1_000,
  });
  const [first] = runs;
  if (!first) throw new Error("no run");
  const scheduleId = roomScheduleWorkflowId(first.request.roomId);
  await worker.runUntil(async () => {
    for (const { request } of runs) {
      await client.workflow.signalWithStart(ROOM_SCHEDULE_WORKFLOW, {
        workflowId: scheduleId,
        taskQueue: RUN_TASK_QUEUE,
        args: [],
        signal: ENQUEUE_RUN_SIGNAL,
        signalArgs: [request],
      });
    }
    for (const { name, request } of runs) {
      const run = client.workflow.getHandle(runWorkflowId(request.runId));
      await untilStarted(client, runWorkflowId(request.runId));
      if (name === "stopped-awaiting") {
        // #387: stopped once it waits for the decision, which it told its schedule.
        while (!(await signalledOut(client, runWorkflowId(request.runId), RUN_PARKED_SIGNAL))) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        await run.signal(STOP_RUN_SIGNAL);
        await run.result();
        continue;
      }
      await run.signal(APPROVAL_DECIDED_SIGNAL, approvalOf(request));
      // Once its schedule gave its place back, the run ends, or stays waiting for good.
      while (!(await signalled(client, runWorkflowId(request.runId), SLOT_GRANTED_SIGNAL))) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      const ended = await Promise.race([
        run.result().then(() => true),
        new Promise<false>((resolve) => setTimeout(() => resolve(false), 3_000)),
      ]);
      // Stuck: cancelled, so its history goes on past the grant it did not act on.
      if (!ended) {
        await run.cancel();
        await run.result().catch(() => undefined);
      }
    }
    await client.workflow.getHandle(scheduleId).result();
  });
  for (const { name, request } of runs) {
    await write(client, `${HISTORIES_DIR}${mode}/`, `agent-run-${name}`, runWorkflowId(request.runId));
  }
  await write(client, `${HISTORIES_DIR}${mode}/`, "room-schedule-approvals", scheduleId);
}

/** #387: whether the workflow `workflowId` sent the signal `name` to another one. */
async function signalledOut(client: Client, workflowId: string, name: string): Promise<boolean> {
  const events = (await client.workflow.getHandle(workflowId).fetchHistory()).events ?? [];
  return events.some((event) => event.signalExternalWorkflowExecutionInitiatedEventAttributes?.signalName === name);
}

/** Whether the workflow `workflowId` received the signal `name`. */
async function signalled(client: Client, workflowId: string, name: string): Promise<boolean> {
  const events = (await client.workflow.getHandle(workflowId).fetchHistory()).events ?? [];
  return events.some((event) => event.workflowExecutionSignaledEventAttributes?.signalName === name);
}

// With a tracer provider, the client's interceptor has a span to put in the headers, as the API's request does.
startTelemetry({ serviceName: "agora-histories" });
const env = await TestWorkflowEnvironment.createLocal({ server: { executable: temporalExecutable() } });
const continuing = await TestWorkflowEnvironment.createLocal({
  server: {
    executable: temporalExecutable(),
    extraArgs: ["--dynamic-config-value", "limit.historyCount.suggestContinueAsNew=1"],
  },
});
try {
  for (const mode of ["with-interceptors", "without-interceptors"] as const) {
    await record(env, mode);
    await recordContinued(continuing, mode);
    const offset = mode === "with-interceptors" ? 0 : 1;
    // #383, the review's first round: the schedule's check finds the run terminated after it continued as new.
    await recordHeld(
      continuing,
      mode,
      { file: "room-schedule-checked", index: 3 + offset, end: "terminate" },
      {
        roomScheduleCheckMs: 500,
      },
    );
    // #383, the review's second round: a run cancelled after the schedule continued as new, with the next one waiting
    // from the start or sent later: before the check, the schedule waited for it with no timer.
    await recordHeld(continuing, mode, { file: "room-schedule-held", index: 5 + offset, end: "cancel" });
    await recordHeld(continuing, mode, { file: "room-schedule-alone", index: 7 + offset, end: "cancel", later: true });
    // #383, the review's third round: a run of another agent wakes the schedule while it waits for its check.
    await recordWoken(env, mode, 9 + offset);
    // #386: runs that wait for an approval, one after a request the gate refused.
    await recordApprovals(env, mode, 11 + offset);
  }
} finally {
  await continuing.teardown();
  await env.teardown();
  await shutdownTelemetry(1_000);
}
process.exit(0);
