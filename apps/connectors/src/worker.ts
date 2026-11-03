import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { workflowSpans } from "@agora/telemetry";
import {
  makeWorkflowExporter,
  OpenTelemetryActivityInboundInterceptor,
} from "@temporalio/interceptors-opentelemetry-v2/lib/worker/index.js";
import { type NativeConnection, Worker } from "@temporalio/worker";
import { createDriveSyncActivities } from "./activities/drive-sync.ts";
import { createUpsertActivities } from "./activities/index.ts";
import { createNotionRootsActivities } from "./activities/notion-roots.ts";
import { createSyncActivities } from "./activities/sync.ts";
import { createSyncDelayActivities } from "./activities/sync-delay.ts";
import type { Deps } from "./deps.ts";
import { CONNECTORS_TASK_QUEUE, ROOTS_TASK_QUEUE, UPSERT_TASK_QUEUE } from "./queues.ts";

/** The workflows from source, bundled when the worker starts: in development and in tests. */
export const workflowsPath = fileURLToPath(new URL("./workflows/index.ts", import.meta.url));

/** ADR-0033: the part of Temporal's OpenTelemetry interceptor that runs in the workflows' sandbox, bundled with them. */
export const workflowInterceptorModules = [
  createRequire(import.meta.url).resolve("@temporalio/interceptors-opentelemetry-v2/lib/workflow-interceptors"),
];

export type WorkerOptions = {
  connection: NativeConnection;
  namespace: string;
  deps: Deps;
  /** How many activities the worker runs at a time: upserts sent to the Core (#244), or syncs reading a source (#251). */
  concurrency: number;
  /** The workflows bundled ahead by the build (the image), or their source. */
  workflows: { workflowBundle: { codePath: string } | { code: string } } | { workflowsPath: string };
};

/** The worker of the upsert queue: one workflow per document, and the activity that calls the Core. */
export function createUpsertWorker(options: WorkerOptions): Promise<Worker> {
  return Worker.create({
    connection: options.connection,
    namespace: options.namespace,
    taskQueue: UPSERT_TASK_QUEUE,
    activities: createUpsertActivities(options.deps),
    maxConcurrentActivityTaskExecutions: options.concurrency,
    interceptors: {
      ...("workflowsPath" in options.workflows ? { workflowModules: workflowInterceptorModules } : {}),
      activity: [(context) => ({ inbound: new OpenTelemetryActivityInboundInterceptor(context) })],
    },
    sinks: { exporter: makeWorkflowExporter(workflowSpans().processor, workflowSpans().resource) },
    ...options.workflows,
  });
}

/** #571 (ADR-0085): the workers of the Connectors' own queues, run and stopped together. */
export type SyncWorkers = Pick<Worker, "run" | "runUntil" | "shutdown">;

/**
 * The workers of the Connectors' own queues (#251): the syncs of the connectors, of Notion and of Google Drive (#253),
 * and, on a queue of their own (#571, ADR-0085), the reads of Notion's roots (#318), so an Owner waiting for the tree in
 * "Choose what to sync" never waits for a slot a sync holds. One sync's batches run one after the other, within the
 * source's limit of requests; `concurrency` is how many syncs read their sources at a time, and `rootsConcurrency`
 * how many reads of the roots run at a time.
 */
export async function createSyncWorker(options: WorkerOptions & { rootsConcurrency: number }): Promise<SyncWorkers> {
  const syncs = await Worker.create({
    connection: options.connection,
    namespace: options.namespace,
    taskQueue: CONNECTORS_TASK_QUEUE,
    // The activities of both sources' syncs, of their delays (#317) and of the reads of Notion's roots (#318): their
    // names do not overlap. ADR-0085: a read now runs on its own queue; the roots' activities stay here for a read
    // started on this queue before, which schedules them here.
    activities: Object.assign(
      createSyncActivities(options.deps),
      createDriveSyncActivities(options.deps),
      createSyncDelayActivities(options.deps),
      createNotionRootsActivities(options.deps),
    ),
    maxConcurrentActivityTaskExecutions: options.concurrency,
    interceptors: {
      ...("workflowsPath" in options.workflows ? { workflowModules: workflowInterceptorModules } : {}),
      activity: [(context) => ({ inbound: new OpenTelemetryActivityInboundInterceptor(context) })],
    },
    sinks: { exporter: makeWorkflowExporter(workflowSpans().processor, workflowSpans().resource) },
    ...options.workflows,
  });
  const roots = await Worker.create({
    connection: options.connection,
    namespace: options.namespace,
    taskQueue: ROOTS_TASK_QUEUE,
    activities: createNotionRootsActivities(options.deps),
    maxConcurrentActivityTaskExecutions: options.rootsConcurrency,
    // A read's workflow lives seconds: a small cache keeps the worker's memory small beside the syncs' (ADR-0085).
    maxCachedWorkflows: 20,
    interceptors: {
      ...("workflowsPath" in options.workflows ? { workflowModules: workflowInterceptorModules } : {}),
      activity: [(context) => ({ inbound: new OpenTelemetryActivityInboundInterceptor(context) })],
    },
    sinks: { exporter: makeWorkflowExporter(workflowSpans().processor, workflowSpans().resource) },
    ...options.workflows,
  });
  return {
    async run() {
      await Promise.all([syncs.run(), roots.run()]);
    },
    runUntil<R>(until: Promise<R> | (() => Promise<R>)): Promise<R> {
      return syncs.runUntil(() => roots.runUntil(until));
    },
    shutdown() {
      syncs.shutdown();
      roots.shutdown();
    },
  };
}
