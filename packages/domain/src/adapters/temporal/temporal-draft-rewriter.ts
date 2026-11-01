import { randomUUID } from "node:crypto";
import { DRAFT_REWRITE_WORKFLOW, RUN_TASK_QUEUE } from "@agora/contracts";
import { Client, Connection } from "@temporalio/client";
import type { DraftRewriter } from "../../ports/draft-rewriter.ts";

// #709 (d), ADR-0084: the API asks the Run Worker for a draft's rewrite by a short workflow on its task queue, which
// carries ids only, and waits for it: the model's 20 s, with room for the worker to take the task.
const DEADLINE = "30 seconds";

type TemporalOptions = { address: string; namespace: string; apiKey?: string | undefined };

/** What the rewriter uses of a Temporal client: running a workflow to its end, and closing the connection. */
type DraftRewriteClient = {
  workflow: {
    execute(
      workflowType: string,
      options: {
        workflowId: string;
        taskQueue: string;
        args: unknown[];
        workflowExecutionTimeout: `${number} seconds`;
      },
    ): Promise<unknown>;
  };
  connection: { close(): Promise<void> };
};

/** The API's client of Temporal: nothing connects until the first ask; an API key means Temporal Cloud, over TLS. */
export function temporalClient(options: TemporalOptions): Client {
  return new Client({
    connection: Connection.lazy({
      address: options.address,
      ...(options.apiKey === undefined ? {} : { tls: true, apiKey: options.apiKey }),
    }),
    namespace: options.namespace,
  });
}

/** `client` is Temporal's in production; a test gives one that answers as Temporal would, with no server. */
export function createTemporalDraftRewriter(
  options: TemporalOptions,
  client: DraftRewriteClient = temporalClient(options),
): DraftRewriter {
  return {
    async rewrite(input) {
      try {
        await client.workflow.execute(DRAFT_REWRITE_WORKFLOW, {
          workflowId: `draft-rewrite-${randomUUID()}`,
          taskQueue: RUN_TASK_QUEUE,
          args: [input],
          workflowExecutionTimeout: DEADLINE,
        });
        return true;
      } catch {
        // Temporal or the worker did not answer in time: no rewrite is left. No error of the SDK is kept.
        return false;
      }
    },
    close: () => client.connection.close(),
  };
}
