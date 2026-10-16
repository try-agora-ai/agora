import {
  AGENT_QUEUE_WORKFLOW,
  agentQueueWorkflowId,
  ENQUEUE_RUN_SIGNAL,
  RUN_TASK_QUEUE,
  type RunRequest,
} from "@agora/contracts";
import { Client, Connection } from "@temporalio/client";
import type { RunLauncher } from "../../ports/run-launcher.ts";

// #18: the only place outside apps/run-worker that imports Temporal, and only its client (ADR-0032).

export type TemporalOptions = {
  /** `host:port` of the Temporal server. */
  address: string;
  namespace: string;
  /** Temporal Cloud's API key; it turns TLS on. Without it, a plain connection (the local development server). */
  apiKey?: string | undefined;
};

/** A connection to Temporal and the client on it. `close()` ends the connection. */
export async function connectTemporal(options: TemporalOptions): Promise<{ client: Client; close(): Promise<void> }> {
  const connection = await Connection.connect({
    address: options.address,
    ...(options.apiKey === undefined ? {} : { tls: true, apiKey: options.apiKey }),
  });
  return { client: new Client({ connection, namespace: options.namespace }), close: () => connection.close() };
}

/**
 * Puts the run in its agent's queue by signal-with-start (ADR-0032): the signal starts the queue when it is not
 * running, and the queue starts the run's workflow, whose id is the run's, refusing a duplicate.
 */
export function createTemporalRunLauncher(client: Client): RunLauncher {
  return {
    async launch(request: RunRequest) {
      await client.workflow.signalWithStart(AGENT_QUEUE_WORKFLOW, {
        workflowId: agentQueueWorkflowId(request.roomId, request.agentId),
        taskQueue: RUN_TASK_QUEUE,
        args: [],
        signal: ENQUEUE_RUN_SIGNAL,
        signalArgs: [request],
      });
    },
  };
}
