import { Client, Connection, WorkflowExecutionAlreadyStartedError } from "@temporalio/client";
import type { UpsertLauncher } from "../ports/upsert-launcher.ts";
import { UPSERT_TASK_QUEUE, upsertWorkflowId } from "../queues.ts";

export type TemporalUpsertLauncherOptions = { address: string; namespace: string; apiKey?: string | undefined };

/** Starts each upsert's workflow on the upsert queue. */
export function createTemporalUpsertLauncher(options: TemporalUpsertLauncherOptions): UpsertLauncher {
  // Connects on the first launch: the service starts, and answers its health check, before Temporal answers.
  let client: Promise<{ connection: Connection; client: Client }> | undefined;
  const connect = () => {
    client ??= Connection.connect({
      address: options.address,
      ...(options.apiKey === undefined ? {} : { tls: true, apiKey: options.apiKey }),
    }).then(
      (connection) => ({ connection, client: new Client({ connection, namespace: options.namespace }) }),
      (error: unknown) => {
        // The next launch tries to connect again instead of failing on the same refusal for good.
        client = undefined;
        throw error;
      },
    );
    return client;
  };
  return {
    async launch(input) {
      const { client: temporal } = await connect();
      try {
        await temporal.workflow.start("upsertDocumentWorkflow", {
          taskQueue: UPSERT_TASK_QUEUE,
          workflowId: upsertWorkflowId(input.upsertId),
          // A launch repeated with the same id is the same upsert; it never runs twice (skill `arquitetura`).
          workflowIdReusePolicy: "REJECT_DUPLICATE",
          args: [input],
        });
      } catch (error) {
        if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
      }
    },
    async close() {
      if (client === undefined) return;
      const { connection } = await client;
      await connection.close();
    },
  };
}
