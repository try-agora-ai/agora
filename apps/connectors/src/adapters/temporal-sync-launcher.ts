import { Client, Connection, WorkflowExecutionAlreadyStartedError, WorkflowNotFoundError } from "@temporalio/client";
import type { SyncRetry } from "../config.ts";
import type {
  RootsReader,
  SyncLauncher,
  SyncProvider,
  SyncResumer,
  SyncWorkflowStart,
} from "../ports/sync-launcher.ts";
import { CONNECTORS_TASK_QUEUE, ROOTS_TASK_QUEUE, rootsReadWorkflowId, syncWorkflowId } from "../queues.ts";
import { reconnectedSignal } from "../workflows/signals.ts";

export type TemporalSyncLauncherOptions = {
  address: string;
  namespace: string;
  apiKey?: string | undefined;
  /** #317: how each sync's batches are retried, handed to its workflow. */
  retry: SyncRetry;
};

/** The workflow of each provider's sync (workflows/index.ts). */
const WORKFLOWS: Record<SyncProvider, string> = { notion: "notionSyncWorkflow", google_drive: "driveSyncWorkflow" };

/**
 * Starts each sync's workflow on the Connectors' task queue (#251, #253), wakes one up when its Connection was
 * reconnected (#255), and starts the reads of a Notion connector's roots (#318).
 */
export function createTemporalSyncLauncher(
  options: TemporalSyncLauncherOptions,
): SyncLauncher & SyncResumer & RootsReader {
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
          args: [{ ...input, retry: options.retry } satisfies SyncWorkflowStart],
        });
      } catch (error) {
        if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
      }
    },
    async read(input) {
      const { client: temporal } = await connect();
      try {
        await temporal.workflow.start("notionRootsWorkflow", {
          // #571 (ADR-0085): on the reads' own queue, never behind the syncs.
          taskQueue: ROOTS_TASK_QUEUE,
          workflowId: rootsReadWorkflowId(input.readId),
          // A read that runs is joined; one that failed or was terminated, which left its id on the connector, runs again.
          workflowIdReusePolicy: "ALLOW_DUPLICATE_FAILED_ONLY",
          args: [input],
        });
      } catch (error) {
        if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
      }
    },
    async resume({ syncId }) {
      const { client: temporal } = await connect();
      try {
        await temporal.workflow.getHandle(syncWorkflowId(syncId)).signal(reconnectedSignal);
      } catch (error) {
        // The sync ended already (a newer selection, its end): no cycle waits for the reconnection.
        if (!(error instanceof WorkflowNotFoundError)) throw error;
      }
    },
    async close() {
      if (client === undefined) return;
      const { connection } = await client;
      await connection.close();
    },
  };
}
