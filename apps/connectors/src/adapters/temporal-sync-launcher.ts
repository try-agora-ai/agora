import { Client, Connection, WorkflowExecutionAlreadyStartedError } from "@temporalio/client";
import type { SyncLauncher, SyncProvider } from "../ports/sync-launcher.ts";
import { CONNECTORS_TASK_QUEUE, syncWorkflowId } from "../queues.ts";

export type TemporalSyncLauncherOptions = { address: string; namespace: string; apiKey?: string | undefined };

/** The workflow of each provider's sync (workflows/index.ts). */
const WORKFLOWS: Record<SyncProvider, string> = { notion: "notionSyncWorkflow", google_drive: "driveSyncWorkflow" };

/** Starts each sync's workflow on the Connectors' task queue (#251, #253). */
export function createTemporalSyncLauncher(options: TemporalSyncLauncherOptions): SyncLauncher {
  // Connects on the first launch, as the upsert launcher: the service answers its health check before Temporal does.
  let client: Promise<{ connection: Connection; client: Client }> | undefined;
  const connect = () => {
    client ??= Connection.connect({
      address: options.address,
      ...(options.apiKey === undefined ? {} : { tls: true, apiKey: options.apiKey }),
    }).then(
      (connection) => ({ connection, client: new Client({ connection, namespace: options.namespace }) }),
      (error: unknown) => {
        client = undefined;
        throw error;
      },
    );
    return client;
  };
  return {
    async launch({ provider, ...input }) {
      const { client: temporal } = await connect();
      try {
        await temporal.workflow.start(WORKFLOWS[provider], {
          taskQueue: CONNECTORS_TASK_QUEUE,
          workflowId: syncWorkflowId(input.syncId),
          // A launch repeated with the same id is the same sync; it never runs twice (skill `arquitetura`).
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
