import { type Service, startService, stopService, waitUntil } from "./processes.ts";
import { stackInfo } from "./stack.ts";

/**
 * The real run worker (apps/run-worker), from source, in a process of its own, with its model provider at
 * `modelUrl` and `env` added (#261: where its telemetry goes). Resolves once it polls Temporal; it bundles the
 * workflows first, which takes a few seconds.
 */
export async function startRunWorker(modelUrl: string, env: Record<string, string> = {}): Promise<Service> {
  const worker = startService("run-worker", "apps/run-worker/", ["--import", "./src/instrument.ts", "src/main.ts"], {
    ...stackInfo().workerEnv,
    ...env,
    OPENAI_BASE_URL: modelUrl,
  });
  await waitUntil(worker, async () => worker.output().includes('"run worker started"'), 60_000);
  return worker;
}

/** Stops the worker as a deploy or Ctrl+C does: SIGTERM, which hands the activities in flight back to Temporal. */
export const stopRunWorker = (worker: Service) => stopService(worker, "SIGTERM");
