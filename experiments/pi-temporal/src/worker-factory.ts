import { fileURLToPath } from "node:url";
import { type NativeConnection, Worker, type WorkerOptions } from "@temporalio/worker";
import * as activities from "./activities/index.ts";
import { TASK_QUEUE } from "./shared.ts";

export const workflowsPath = fileURLToPath(new URL("./workflows/index.ts", import.meta.url));

/** Worker mínimo: nenhuma opção de empacotamento (`ignoreModules`, `webpackConfigHook`) é usada. */
export function createWorker(connection: NativeConnection, overrides: Partial<WorkerOptions> = {}): Promise<Worker> {
  return Worker.create({
    connection,
    namespace: "default",
    taskQueue: TASK_QUEUE,
    workflowsPath,
    activities,
    ...overrides,
  });
}
