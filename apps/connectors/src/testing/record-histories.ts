// Records the histories `sync-replay.wf.test.ts` replays (#317): the workflows of a Notion sync and of a Google Drive
// sync as they are now, with Temporal's OpenTelemetry interceptors, as the service runs them. Run it again, and commit
// what it writes in a folder of its own, when a change to a sync's workflow is meant to change its history: the replay
// test proves that the histories recorded before still replay. The activities are fakes with the real ones' types: a
// replay never runs an activity, it reads its result from the history.
//
// Usage, from apps/connectors: bun run histories:record <folder>
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { workflowSpans } from "@agora/telemetry";
import { ApplicationFailure } from "@temporalio/activity";
import { Client } from "@temporalio/client";
import { historyToJSON } from "@temporalio/common/lib/proto-utils.js";
import { makeWorkflowExporter } from "@temporalio/interceptors-opentelemetry-v2/lib/worker/index.js";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { temporalExecutable } from "../../../../tests/config.ts";
import type { DriveSyncActivities } from "../activities/drive-sync.ts";
import type { SyncActivities } from "../activities/sync.ts";
import { CONNECTORS_TASK_QUEUE, syncWorkflowId } from "../queues.ts";
import { workflowInterceptorModules, workflowsPath } from "../worker.ts";

const folder = process.argv[2];
if (folder === undefined || !/^[a-z0-9-]+$/.test(folder)) throw new Error("Usage: histories:record <folder>");
const HISTORIES_DIR = fileURLToPath(new URL(`../workflows/histories/${folder}/`, import.meta.url));

const IDENTITY = "agora-histories";

/**
 * How each recorded sync goes: through its load and a cycle, then stopped; its batch failing for now on every attempt
 * (the source down), past the attempts of its retry policy; or failing for good (a refusal).
 */
type Scenario = "cycled" | "unavailable" | "refused";
const SCENARIOS: Scenario[] = ["cycled", "unavailable", "refused"];

/** A failure for now: retried by the workflow's policy, each attempt right after the one before. */
const forNow = (code: string) =>
  ApplicationFailure.create({ message: "The sync could not go on now", type: code, nextRetryDelay: 1 });

/** The ids of one recording: fixed, so the files keep their names. */
function inputOf(provider: number, scenario: number) {
  const id = (kind: number) =>
    `0199e5c2-0000-7000-8000-${String(kind * 100 + provider * 10 + scenario).padStart(12, "0")}`;
  return { workspaceId: id(1), connectorId: id(2), syncId: id(3) };
}

function fakeActivities(scenarioOf: Map<string, Scenario>): SyncActivities & DriveSyncActivities {
  const batches = new Map<string, number>();
  const scenario = (syncId: string) => scenarioOf.get(syncId) ?? "cycled";
  /** The load's batches: one with more left, then the work list is empty; the cycle's drain finds it empty too. */
  const batch = async (input: { syncId: string }, code: string) => {
    if (scenario(input.syncId) === "unavailable") throw forNow(code);
    if (scenario(input.syncId) === "refused") throw ApplicationFailure.nonRetryable("The sync cannot go on", code);
    const taken = (batches.get(input.syncId) ?? 0) + 1;
    batches.set(input.syncId, taken);
    return taken === 1 ? ("more" as const) : ("done" as const);
  };
  return {
    syncNotionBatch: (input) => batch(input, "notion_unavailable"),
    queuedSyncUpserts: async () => 0,
    // The first cycle sweeps too, so the recording goes through every stage.
    notionCadence: async () => ({ cycleMs: 10, sweepMs: 10 }),
    findNotionChanges: async () => ({ startedAtMs: 1_000 }),
    endNotionCycle: async () => undefined,
    sweepNotionBatch: async () => ({ startedAtMs: 1_000, checked: 2, removed: 1, next: null }),
    endNotionSweep: async () => undefined,
    finishNotionSync: async () => undefined,
    startDriveCursors: async () => "done",
    syncDriveBatch: (input) => batch(input, "drive_unavailable"),
    queuedDriveUpserts: async () => 0,
    pruneDriveSync: async () => ({ removing: 1 }),
    removeDriveBatch: async () => ({ next: null, removed: 1 }),
    driveCycleMs: async () => 10,
    beginDriveCycle: async () => ({ startedAtMs: 1_000 }),
    findDriveChanges: async (_input, after) =>
      after === null ? { cursorId: "cursor-1", ended: true, changes: 1, queued: 1, removing: 0 } : "done",
    newDriveSyncId: async () => "0199e5c2-0000-7000-8000-000000000999",
    restartDriveSync: async () => "restarted",
    endDriveCycle: async () => undefined,
    finishDriveSync: async () => undefined,
  };
}

const withoutStacks = (key: string, value: unknown) => (key === "stackTrace" ? "" : value);

/** Resolves once the history of `workflowId` holds `count` completed activities of `activityType`. */
async function untilCompleted(client: Client, workflowId: string, activityType: string, count: number) {
  for (;;) {
    const events = (await client.workflow.getHandle(workflowId).fetchHistory()).events ?? [];
    const scheduled = new Set(
      events.flatMap((event) =>
        event.activityTaskScheduledEventAttributes?.activityType?.name === activityType ? [String(event.eventId)] : [],
      ),
    );
    const completed = events.filter((event) =>
      scheduled.has(String(event.activityTaskCompletedEventAttributes?.scheduledEventId)),
    ).length;
    if (completed >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Writes the history of `workflowId` to `<file>.json`. */
async function write(client: Client, file: string, workflowId: string) {
  const history = await client.workflow.getHandle(workflowId).fetchHistory();
  // A failure's stack holds the paths of this machine; a replay never reads it.
  const json = JSON.stringify(JSON.parse(historyToJSON(history), withoutStacks), null, 2);
  writeFileSync(`${HISTORIES_DIR}${file}.json`, `${json}\n`);
}

const PROVIDERS = [
  { name: "notion", workflow: "notionSyncWorkflow", cycleEnd: "endNotionCycle" },
  { name: "drive", workflow: "driveSyncWorkflow", cycleEnd: "endDriveCycle" },
] as const;

const env = await TestWorkflowEnvironment.createLocal({ server: { executable: temporalExecutable() } });
try {
  const runs = PROVIDERS.flatMap((provider, p) =>
    SCENARIOS.map((scenario, s) => ({ provider, scenario, input: inputOf(p + 1, s + 1) })),
  );
  const worker = await Worker.create({
    connection: env.nativeConnection,
    namespace: env.namespace ?? "default",
    taskQueue: CONNECTORS_TASK_QUEUE,
    // Not the default `pid@host`: the files are committed, and the machine's name has no place in them.
    identity: IDENTITY,
    workflowsPath,
    interceptors: { workflowModules: workflowInterceptorModules },
    sinks: { exporter: makeWorkflowExporter(workflowSpans().processor, workflowSpans().resource) },
    activities: fakeActivities(new Map(runs.map((run) => [run.input.syncId, run.scenario]))),
  });
  const client = new Client({ connection: env.connection, namespace: env.namespace ?? "default", identity: IDENTITY });
  rmSync(HISTORIES_DIR, { recursive: true, force: true });
  mkdirSync(HISTORIES_DIR, { recursive: true });
  await worker.runUntil(async () => {
    for (const { provider, scenario, input } of runs) {
      const workflowId = syncWorkflowId(input.syncId);
      const handle = await client.workflow.start(provider.workflow, {
        taskQueue: CONNECTORS_TASK_QUEUE,
        workflowId,
        args: [input],
      });
      if (scenario === "cycled") {
        // A synced connector's cycles never end: recorded once its first cycle ended, then stopped.
        await untilCompleted(client, workflowId, provider.cycleEnd, 1);
        await write(client, `${provider.name}-sync-${scenario}`, workflowId);
        await handle.terminate("recorded");
      } else {
        await handle.result();
        await write(client, `${provider.name}-sync-${scenario}`, workflowId);
      }
    }
  });
} finally {
  await env.teardown();
}
process.exit(0);
