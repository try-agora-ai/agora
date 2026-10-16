import { fileURLToPath } from "node:url";
import { RUN_TASK_QUEUE } from "@agora/contracts";
import { type NativeConnection, Worker } from "@temporalio/worker";
import { type ActivityDeps, createActivities } from "./activities/index.ts";
import type { RunSettings } from "./config.ts";

/** The workflows from source, bundled when the worker starts: in development and in tests. */
export const workflowsPath = fileURLToPath(new URL("./workflows/index.ts", import.meta.url));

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
    activities: createActivities(options.deps, options.settings),
    maxHeartbeatThrottleInterval: options.maxHeartbeatThrottleMs,
    shutdownGraceTime: options.shutdownGraceMs,
    ...(options.identity === undefined ? {} : { identity: options.identity }),
    ...options.workflows,
  });
}
