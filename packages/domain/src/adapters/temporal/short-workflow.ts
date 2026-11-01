import { randomUUID } from "node:crypto";
import { RUN_TASK_QUEUE } from "@agora/contracts";
import { Client, Connection } from "@temporalio/client";

// ADR-0084: the API asks the Run Worker for one answer by a short workflow on the runs' queue, which carries ids only,
// and waits for it. The draft's rewrite (#709 d) and Metis in the agent's editor (#761) ask this way.

export type TemporalOptions = { address: string; namespace: string; apiKey?: string | undefined };

/** What a short workflow uses of a Temporal client: running a workflow to its end, and closing the connection. */
export type ShortWorkflowClient = {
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

/**
 * Runs `workflowType` with `ask` as its one argument, a workflow of its own each time (`<idPrefix>-<uuid>`), and waits at
 * most `deadline`: true once it ended, false when Temporal or the worker did not answer in time. Never rejects.
 */
export async function runShortWorkflow(
  client: ShortWorkflowClient,
  workflowType: string,
  idPrefix: string,
  deadline: `${number} seconds`,
  ask: unknown,
): Promise<boolean> {
  try {
    await client.workflow.execute(workflowType, {
      workflowId: `${idPrefix}-${randomUUID()}`,
      taskQueue: RUN_TASK_QUEUE,
      args: [ask],
      workflowExecutionTimeout: deadline,
    });
    return true;
  } catch {
    // No error of the SDK is kept: the answer is simply not there.
    return false;
  }
}
