import { TestWorkflowEnvironment } from "@temporalio/testing";
import type { Worker } from "@temporalio/worker";
import type { Deps } from "../deps.ts";
import { createUpsertWorker, workflowsPath } from "../worker.ts";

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
