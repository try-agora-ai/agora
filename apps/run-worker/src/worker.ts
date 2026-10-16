import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { RUN_TASK_QUEUE } from "@agora/contracts";
import { workflowSpans } from "@agora/telemetry";
import {
  makeWorkflowExporter,
  OpenTelemetryActivityInboundInterceptor,
} from "@temporalio/interceptors-opentelemetry-v2/lib/worker/index.js";
import { type NativeConnection, Worker } from "@temporalio/worker";
import { type ActivityDeps, createActivities } from "./activities/index.ts";
import type { RunSettings } from "./config.ts";
import { tracedAgentRuntime } from "./traced-agent-runtime.ts";

/** The workflows from source, bundled when the worker starts: in development and in tests. */
export const workflowsPath = fileURLToPath(new URL("./workflows/index.ts", import.meta.url));

/**
 * ADR-0033: the part of Temporal's OpenTelemetry interceptor that runs in the workflows' sandbox, bundled with them.
 * It continues the trace the workflow's headers carry and passes it on to the child workflows and the activities.
 */
export const workflowInterceptorModules = [
  createRequire(import.meta.url).resolve("@temporalio/interceptors-opentelemetry-v2/lib/workflow-interceptors"),
];

export type RunWorkerOptions = {
  connection: NativeConnection;
  namespace: string;
  deps: ActivityDeps;
  settings: RunSettings;
  /**
   * #18, item 9: the SDK groups heartbeats and sends one at most this often; a cancellation reaches the activity
   * only in the answer to one. Temporal's default (0.8 × the heartbeat timeout) makes it take some 22 seconds.
   */
  maxHeartbeatThrottleMs: number;
  /** How long a shutdown waits for activities in flight before it cancels them (`workerShutdown`). */
  shutdownGraceMs: number;
  /** The workflows bundled ahead by the build (the image), or their source. */
  workflows: { workflowBundle: { codePath: string } } | { workflowsPath: string };
  identity?: string;
};

/** The run worker: the workflows and activities of runs, on their own task queue (#18, item 3). */
export function createRunWorker(options: RunWorkerOptions): Promise<Worker> {
  return Worker.create({
    connection: options.connection,
    namespace: options.namespace,
    taskQueue: RUN_TASK_QUEUE,
    activities: createActivities(
      { ...options.deps, agentRuntime: tracedAgentRuntime(options.deps.agentRuntime) },
      options.settings,
    ),
    // ADR-0033: each activity runs in a span of the trace its workflow passed on, and the workflows' spans leave their
    // sandbox through the sink, to the same processor as every other span. With the telemetry off, both are inert.
    interceptors: {
      // A bundle prebuilt by the build has the workflow module in it already (`bundle-workflows.ts`).
      ...("workflowsPath" in options.workflows ? { workflowModules: workflowInterceptorModules } : {}),
      activity: [(context) => ({ inbound: new OpenTelemetryActivityInboundInterceptor(context) })],
    },
    sinks: { exporter: makeWorkflowExporter(workflowSpans().processor, workflowSpans().resource) },
    maxHeartbeatThrottleInterval: options.maxHeartbeatThrottleMs,
    shutdownGraceTime: options.shutdownGraceMs,
    ...(options.identity === undefined ? {} : { identity: options.identity }),
    ...options.workflows,
  });
}
