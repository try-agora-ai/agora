import { randomUUID } from "node:crypto";
import { RUN_TASK_QUEUE, TOOL_OPERATIONS_WORKFLOW } from "@agora/contracts";
import { Client, Connection } from "@temporalio/client";
import { err, type Result } from "../../platform/result.ts";
import type { ToolOperations, ToolOperationsError } from "../../ports/tool-operations.ts";
import type { ToolServerOperation } from "../../ports/tool-server.ts";

// #642 (ADR-0077, D4): the API asks the Run Worker for a Tool's operations by a short workflow on its task queue, and
// waits for its answer: the operations, never the token, which only the Run Worker reads.

/** The vault's read and the server's list, 5 s and 30 s, with room for the worker to take the task. */
const DEADLINE = "60 seconds";

type TemporalOptions = { address: string; namespace: string; apiKey?: string | undefined };

export function createTemporalToolOperations(options: TemporalOptions): ToolOperations {
  const connection = Connection.lazy({
    address: options.address,
    ...(options.apiKey === undefined ? {} : { tls: true, apiKey: options.apiKey }),
  });
  const client = new Client({ connection, namespace: options.namespace });
  return {
    async listWithCredential(input) {
      try {
        return await client.workflow.execute<
          (args: typeof input) => Promise<Result<ToolServerOperation[], ToolOperationsError>>
        >(TOOL_OPERATIONS_WORKFLOW, {
          workflowId: `tool-operations-${randomUUID()}`,
          taskQueue: RUN_TASK_QUEUE,
          args: [input],
          workflowExecutionTimeout: DEADLINE,
        });
      } catch {
        // Temporal or the worker did not answer in time; no error of the SDK is kept, it may quote the input.
        return err({ code: "credential_unavailable" });
      }
    },
    close: () => connection.close(),
  };
}
