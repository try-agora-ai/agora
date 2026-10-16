import {
  AGENT_QUEUE_WORKFLOW,
  agentQueueWorkflowId,
  ENQUEUE_RUN_SIGNAL,
  RUN_TASK_QUEUE,
  type RunRequest,
  runWorkflowId,
} from "@agora/contracts";
import { Client, Connection, WorkflowNotFoundError } from "@temporalio/client";
import type { RunLauncher } from "../../ports/run-launcher.ts";

// #18: the only place outside apps/run-worker that imports Temporal, and only its client (ADR-0034).

type TemporalOptions = {
  /** `host:port` of the Temporal server. */
  address: string;
  namespace: string;
  /** Temporal Cloud's API key; it turns TLS on. Without it, a plain connection (the local development server). */
  apiKey?: string | undefined;
};

/**
 * Puts each run in its agent's queue in the Room by signal-with-start (ADR-0034): the signal starts the queue when it
 * is not running, and the queue starts the run's workflow, whose id is the run's, refusing a duplicate. The
 * connection opens on the first launch, so whoever holds the launcher starts without Temporal being up.
 */
export function createTemporalRunLauncher(options: TemporalOptions): RunLauncher {
  const connection = Connection.lazy({
    address: options.address,
    ...(options.apiKey === undefined ? {} : { tls: true, apiKey: options.apiKey }),
  });
  const client = new Client({ connection, namespace: options.namespace });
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
    async isLaunched(runId: string) {
      try {
        await client.workflow.getHandle(runWorkflowId(runId)).describe();
        return true;
      } catch (error) {
        if (error instanceof WorkflowNotFoundError) return false;
        throw error;
      }
    },
    close: () => connection.close(),
  };
}
