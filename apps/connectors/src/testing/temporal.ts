import type { WorkflowHandle } from "@temporalio/client";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { bundleWorkflowCode, type Worker } from "@temporalio/worker";
import { temporalExecutable } from "../../../../tests/config.ts";
import type { Deps } from "../deps.ts";
import {
  createSyncWorker,
  createUpsertWorker,
  type SyncWorkers,
  workflowInterceptorModules,
  workflowsPath,
} from "../worker.ts";

// #819: compiling the workflows takes seconds of CPU, and was most of this package's test time: each worker a test made
// compiled them again. One compilation per Vitest worker, made as the image's build makes it (`bundle-workflows.ts`).
let bundled: Promise<{ code: string }> | undefined;
const testWorkflows = async () => {
  bundled ??= bundleWorkflowCode({ workflowsPath, workflowInterceptorModules });
  return { workflowBundle: await bundled };
};

/**
 * Temporal's development server for a test file: the SDK's local environment, the same server binary as
 * `temporal server start-dev` (skill `testes`, "Workflow").
 */
export function startTemporal(): Promise<TestWorkflowEnvironment> {
  // #1139: the binary `bun run temporal:prepare` keeps, so no test spends its download.
  return TestWorkflowEnvironment.createLocal({ server: { executable: temporalExecutable() } });
}

/** The upsert queue's worker on the test server, with the given deps. */
export async function upsertWorkerFor(env: TestWorkflowEnvironment, deps: Deps): Promise<Worker> {
  return createUpsertWorker({
    connection: env.nativeConnection,
    namespace: env.namespace ?? "default",
    deps,
    concurrency: 4,
    workflows: await testWorkflows(),
  });
}

/** The workers of the Connectors' own queues on the test server (#251): the syncs, and the reads of the roots (#571). */
export async function syncWorkerFor(env: TestWorkflowEnvironment, deps: Deps): Promise<SyncWorkers> {
  return createSyncWorker({
    connection: env.nativeConnection,
    namespace: env.namespace ?? "default",
    deps,
    concurrency: 2,
    rootsConcurrency: 2,
    workflows: await testWorkflows(),
  });
}

/** Resolves once the workflow has started its first timer, a durable wait; gives up once `ended` says so. */
export async function firstTimer(handle: Pick<WorkflowHandle, "fetchHistory">, ended: () => boolean): Promise<void> {
  while (!ended()) {
    const history = await handle.fetchHistory();
    if (history.events?.some((event) => event.timerStartedEventAttributes)) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** #317: the type of each activity whose attempts a workflow's history shows failing past its retry policy, in order. */
export async function failedActivities(handle: Pick<WorkflowHandle, "fetchHistory">): Promise<string[]> {
  const events = (await handle.fetchHistory()).events ?? [];
  const types = new Map(
    events.flatMap((event) => {
      const name = event.activityTaskScheduledEventAttributes?.activityType?.name;
      return name ? [[String(event.eventId), name] as const] : [];
    }),
  );
  return events.flatMap((event) => {
    const failed = event.activityTaskFailedEventAttributes;
    return failed ? [types.get(String(failed.scheduledEventId)) ?? "unknown"] : [];
  });
}

/**
 * #317: how many of a workflow's timers its history shows started and not yet fired nor canceled. A signal sent once
 * this is 1 reaches the workflow during the wait, not before it: what the delay's state in the database cannot tell.
 */
export async function openTimers(handle: Pick<WorkflowHandle, "fetchHistory">): Promise<number> {
  const events = (await handle.fetchHistory()).events ?? [];
  const closed = new Set(
    events.flatMap((event) => {
      const id = event.timerFiredEventAttributes?.timerId ?? event.timerCanceledEventAttributes?.timerId;
      return id ? [id] : [];
    }),
  );
  return events.filter((event) => {
    const id = event.timerStartedEventAttributes?.timerId;
    return id && !closed.has(id);
  }).length;
}

/** #317: how many of a workflow's timers its history shows canceled before they fired. */
export async function canceledTimers(handle: Pick<WorkflowHandle, "fetchHistory">): Promise<number> {
  const events = (await handle.fetchHistory()).events ?? [];
  return events.filter((event) => event.timerCanceledEventAttributes).length;
}

/**
 * Everything a workflow's history holds as text: every string, and every payload decoded as UTF-8 (the history keeps
 * them as bytes, which a JSON of it would not show).
 */
export function historyText(history: unknown): string {
  const parts: string[] = [];
  const walk = (value: unknown): void => {
    if (typeof value === "string") parts.push(value);
    else if (value instanceof Uint8Array) parts.push(Buffer.from(value).toString("utf8"));
    else if (Array.isArray(value)) for (const item of value) walk(item);
    else if (typeof value === "object" && value !== null) for (const item of Object.values(value)) walk(item);
  };
  walk(history);
  return parts.join("\n");
}
