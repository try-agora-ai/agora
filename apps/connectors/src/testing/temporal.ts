import type { WorkflowHandle } from "@temporalio/client";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import type { Worker } from "@temporalio/worker";
import type { Deps } from "../deps.ts";
import { createRootsWorker, createSyncWorker, createUpsertWorker, workflowsPath } from "../worker.ts";

/**
 * Temporal's development server for a test file: the SDK's local environment, the same server binary as
 * `temporal server start-dev` (skill `testes`, "Workflow").
 */
export function startTemporal(): Promise<TestWorkflowEnvironment> {
  return TestWorkflowEnvironment.createLocal();
}

/** The upsert queue's worker on the test server, with the given deps. */
export function upsertWorkerFor(env: TestWorkflowEnvironment, deps: Deps): Promise<Worker> {
  return createUpsertWorker({
    connection: env.nativeConnection,
    namespace: env.namespace ?? "default",
    deps,
    concurrency: 4,
    workflows: { workflowsPath },
  });
}

/** The worker of the Connectors' own queue on the test server (#251): the syncs. */
export function syncWorkerFor(env: TestWorkflowEnvironment, deps: Deps): Promise<Worker> {
  return createSyncWorker({
    connection: env.nativeConnection,
    namespace: env.namespace ?? "default",
    deps,
    concurrency: 2,
    workflows: { workflowsPath },
  });
}

/** The worker of the reads of Notion's roots on the test server (#571, ADR-0085), apart from the syncs'. */
export function rootsWorkerFor(env: TestWorkflowEnvironment, deps: Deps): Promise<Worker> {
  return createRootsWorker({
    connection: env.nativeConnection,
    namespace: env.namespace ?? "default",
    deps,
    concurrency: 2,
    workflows: { workflowsPath },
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
