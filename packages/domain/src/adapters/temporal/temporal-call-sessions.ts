import {
  CALL_ENDED_SIGNAL,
  CALL_LINE_SIGNAL,
  CALL_SESSION_WORKFLOW,
  CALL_SPEECH_ENDED_SIGNAL,
  type CallSessionStart,
  callSessionWorkflowId,
  RUN_TASK_QUEUE,
} from "@agora/contracts";
import { Client, Connection, WorkflowExecutionAlreadyStartedError, WorkflowNotFoundError } from "@temporalio/client";
import type { CallSessions } from "../../ports/call-sessions.ts";

/**
 * #1043: each call's workflow, by signal-with-start: the first line starts it, and every line after is a signal to the
 * same workflow, which takes them one at a time. The connection opens on the first line.
 */
export function createTemporalCallSessions(options: {
  address: string;
  namespace: string;
  apiKey?: string | undefined;
}): CallSessions & { close(): Promise<void> } {
  const connection = Connection.lazy({
    address: options.address,
    ...(options.apiKey === undefined ? {} : { tls: true, apiKey: options.apiKey }),
  });
  const client = new Client({ connection, namespace: options.namespace });
  return {
    async watch({ callId, workspaceId, joinAt }) {
      const start: CallSessionStart = { callId, workspaceId, ...(joinAt === undefined ? {} : { joinAt }) };
      try {
        await client.workflow.start(CALL_SESSION_WORKFLOW, {
          workflowId: callSessionWorkflowId(callId),
          taskQueue: RUN_TASK_QUEUE,
          args: [start],
        });
      } catch (error) {
        // A line arrived first and started it: it watches the same deadline.
        if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
      }
    },
    async tellLine({ callId, workspaceId, seq }) {
      const start: CallSessionStart = { callId, workspaceId };
      await client.workflow.signalWithStart(CALL_SESSION_WORKFLOW, {
        workflowId: callSessionWorkflowId(callId),
        taskQueue: RUN_TASK_QUEUE,
        args: [start],
        signal: CALL_LINE_SIGNAL,
        signalArgs: [seq],
      });
    },
    async tellSpeechEnded({ callId, runId }) {
      try {
        await client.workflow.getHandle(callSessionWorkflowId(callId)).signal(CALL_SPEECH_ENDED_SIGNAL, runId);
      } catch (error) {
        if (!(error instanceof WorkflowNotFoundError)) throw error;
      }
    },
    async tellEnded({ callId }) {
      try {
        await client.workflow.getHandle(callSessionWorkflowId(callId)).signal(CALL_ENDED_SIGNAL);
      } catch (error) {
        if (!(error instanceof WorkflowNotFoundError)) throw error;
      }
    },
    close: () => connection.close(),
  };
}
