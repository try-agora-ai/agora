import {
  APPROVAL_DECIDED_SIGNAL,
  ENQUEUE_RUN_SIGNAL,
  ROOM_SCHEDULE_WORKFLOW,
  RUN_TASK_QUEUE,
  type RunRequest,
  roomScheduleWorkflowId,
  runWorkflowId,
  SCHEDULED_RUNS_QUERY,
  STOP_RUN_SIGNAL,
} from "@agora/contracts";
import { Client, Connection, WorkflowNotFoundError } from "@temporalio/client";
import { OpenTelemetryWorkflowClientInterceptor } from "@temporalio/interceptors-opentelemetry-v2/lib/client/index.js";
import type { RunLauncher } from "../../ports/run-launcher.ts";

// #18: the only place outside apps/run-worker that imports Temporal, and only its client (ADR-0034) with its
// OpenTelemetry interceptor (ADR-0033).

type TemporalOptions = {
  /** `host:port` of the Temporal server. */
  address: string;
  namespace: string;
  /** Temporal Cloud's API key; it turns TLS on. Without it, a plain connection (the local development server). */
  apiKey?: string | undefined;
};

/**
 * Puts each run in its Room's schedule by signal-with-start (ADR-0034, ADR-0066): the signal starts the schedule when
 * it is not running, and the schedule starts the run's workflow, whose id is the run's, refusing a duplicate, when the
 * run's agent and the Room have room for it. The connection opens on the first launch, so whoever holds the launcher
 * starts without Temporal being up.
 */
export function createTemporalRunLauncher(options: TemporalOptions): RunLauncher {
  const connection = Connection.lazy({
    address: options.address,
    ...(options.apiKey === undefined ? {} : { tls: true, apiKey: options.apiKey }),
  });
  // ADR-0033: the interceptor carries the active trace (the API's request) into the workflow's headers, so the run
  // goes on in the same trace on the worker. With the telemetry off, its spans record nothing and the header is empty.
  const client = new Client({
    connection,
    namespace: options.namespace,
    interceptors: { workflow: [new OpenTelemetryWorkflowClientInterceptor()] },
  });
  return {
    async launch(request: RunRequest) {
      await client.workflow.signalWithStart(ROOM_SCHEDULE_WORKFLOW, {
        workflowId: roomScheduleWorkflowId(request.roomId),
        taskQueue: RUN_TASK_QUEUE,
        args: [],
        signal: ENQUEUE_RUN_SIGNAL,
        signalArgs: [request],
      });
    },
    async isLaunched({ runId, roomId }) {
      try {
        await client.workflow.getHandle(runWorkflowId(runId)).describe();
        return true;
      } catch (error) {
        if (!(error instanceof WorkflowNotFoundError)) throw error;
      }
      // #383: a run waiting its turn has no workflow yet; its Room's schedule holds it.
      try {
        const held = await client.workflow
          .getHandle(roomScheduleWorkflowId(roomId))
          .query<string[]>(SCHEDULED_RUNS_QUERY);
        return held.includes(runId);
      } catch (error) {
        if (error instanceof WorkflowNotFoundError) return false;
        throw error;
      }
    },
    async tellDecision({ runId, approvalId }) {
      try {
        await client.workflow.getHandle(runWorkflowId(runId)).signal(APPROVAL_DECIDED_SIGNAL, approvalId);
      } catch (error) {
        // The run's workflow ended (stopped, failed): nothing waits for the decision any longer.
        if (!(error instanceof WorkflowNotFoundError)) throw error;
      }
    },
    async tellStop({ runId }) {
      try {
        await client.workflow.getHandle(runWorkflowId(runId)).signal(STOP_RUN_SIGNAL);
      } catch (error) {
        // The run's workflow ended: there is nothing left to stop.
        if (!(error instanceof WorkflowNotFoundError)) throw error;
      }
    },
    close: () => connection.close(),
  };
}
