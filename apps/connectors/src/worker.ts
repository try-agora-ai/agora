import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { workflowSpans } from "@agora/telemetry";
import {
  makeWorkflowExporter,
  OpenTelemetryActivityInboundInterceptor,
} from "@temporalio/interceptors-opentelemetry-v2/lib/worker/index.js";
import { type NativeConnection, Worker } from "@temporalio/worker";
import { createUpsertActivities } from "./activities/index.ts";
import type { Deps } from "./deps.ts";
import { UPSERT_TASK_QUEUE } from "./queues.ts";

/** The workflows from source, bundled when the worker starts: in development and in tests. */
export const workflowsPath = fileURLToPath(new URL("./workflows/index.ts", import.meta.url));

/** ADR-0033: the part of Temporal's OpenTelemetry interceptor that runs in the workflows' sandbox, bundled with them. */
export const workflowInterceptorModules = [
  createRequire(import.meta.url).resolve("@temporalio/interceptors-opentelemetry-v2/lib/workflow-interceptors"),
];

export type UpsertWorkerOptions = {
  connection: NativeConnection;
  namespace: string;
  deps: Deps;
  /** The queue's throttle (#244): how many upserts this worker sends to the Core at a time. */
  concurrency: number;
  /** The workflows bundled ahead by the build (the image), or their source. */
  workflows: { workflowBundle: { codePath: string } } | { workflowsPath: string };
};

/** The worker of the upsert queue: one workflow per document, and the activity that calls the Core. */
export function createUpsertWorker(options: UpsertWorkerOptions): Promise<Worker> {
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
