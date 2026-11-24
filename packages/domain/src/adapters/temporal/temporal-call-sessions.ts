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
          // #1217: a call's workflow runs once: one that ended (its call ended) is never started again.
          workflowIdReusePolicy: "REJECT_DUPLICATE",
        });
      } catch (error) {
        // A line arrived first and started it: it watches the same deadline.
        if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
      }
    },
    async tellLine({ callId, workspaceId, seq, people }) {
      const start: CallSessionStart = { callId, workspaceId };
      // Only ids cross into the workflow's history (ADR-0014).
      const signalArgs: [number, string[]?] = people === undefined ? [seq] : [seq, people];
      await client.workflow.signalWithStart(CALL_SESSION_WORKFLOW, {
        workflowId: callSessionWorkflowId(callId),
        taskQueue: RUN_TASK_QUEUE,
        args: [start],
        workflowIdReusePolicy: "REJECT_DUPLICATE",
        signal: CALL_LINE_SIGNAL,
        signalArgs,
      });
    },
    async tellSpeechEnded({ callId, runId }) {
      try {
        await client.workflow.getHandle(callSessionWorkflowId(callId)).signal(CALL_SPEECH_ENDED_SIGNAL, runId);
      } catch (error) {
        if (!(error instanceof WorkflowNotFoundError)) throw error;
      }
    },
    async tellEnded({ callId, workspaceId }) {
      const start: CallSessionStart = { callId, workspaceId };
      try {
        // #1217: with start: a call that ended before its workflow began (it ended while its room opened) still gets
        // one, which ends at once and writes the notes, and a late `watch` finds it and starts nothing.
        await client.workflow.signalWithStart(CALL_SESSION_WORKFLOW, {
          workflowId: callSessionWorkflowId(callId),
          taskQueue: RUN_TASK_QUEUE,
          args: [start],
          workflowIdReusePolicy: "REJECT_DUPLICATE",
          signal: CALL_ENDED_SIGNAL,
          signalArgs: [],
        });
      } catch (error) {
        // The workflow ended already: nothing to tell.
        if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
      }
    },
    close: () => connection.close(),
  };
}
