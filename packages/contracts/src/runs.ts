import { toPublicId } from "./ids.ts";

// The names that whoever starts a run and the worker that executes it must agree on (#18). Pure values only:
// the workflow code imports this file.

/** The task queue of the run worker, apart from any other worker's. */
export const RUN_TASK_QUEUE = "agent-runs";

/** The workflow of one run of an agent. Its id is the run's id (`run_…`). */
export const RUN_WORKFLOW = "agentRunWorkflow";

/**
 * The queue of the runs of one agent in one Room (ADR-0034), through which every run entered before #383. It stays
 * registered on the worker for the executions still open.
 */
export const AGENT_QUEUE_WORKFLOW = "agentQueueWorkflow";

/** #383: the schedule of the runs of one Room (ADR-0066): every run enters through it. */
export const ROOM_SCHEDULE_WORKFLOW = "roomScheduleWorkflow";

/**
 * #642 (ADR-0077, D4): the short workflow the API runs on the Run Worker to list the operations of a Tool connected by
 * OAuth, whose token only the Run Worker may read; it answers the operations, never the token.
 */
export const TOOL_OPERATIONS_WORKFLOW = "toolOperationsWorkflow";

/**
 * #709 (d), ADR-0084: the short workflow the API runs on the Run Worker to rewrite a draft with the workspace's model,
 * which only the Run Worker may call. It carries ids only: the draft and its rewrite pass by Valkey.
 */
export const DRAFT_REWRITE_WORKFLOW = "draftRewriteWorkflow";

/**
 * #761, ADR-0083: the short workflow the API runs on the Run Worker for Metis in the agent's editor, as the draft's
 * rewrite runs (ADR-0084): ids only; the draft, the conversation and the answer pass by Valkey.
 */
export const AGENT_ASSIST_WORKFLOW = "agentAssistWorkflow";

/** The signal that puts a run in its Room's schedule (and, before #383, in its agent's queue). */
export const ENQUEUE_RUN_SIGNAL = "enqueueRun";

/**
 * #383: a run of the schedule went to wait for an approval: its agent and its place in the Room are free. With the run's
 * id and the number of that wait, from 1, which tells a copy or a late signal from the run's next wait.
 */
export const RUN_PARKED_SIGNAL = "runParked";

/**
 * #383: a parked run has its decision and asks the schedule for a place again, ahead of the waiting runs. With the
 * run's id and the number of the wait it ends; one that arrives before its `runParked` waits for it.
 */
export const RUN_RESUME_SIGNAL = "runResume";

/** #383: a run the schedule started ended: its agent and its place in the Room are free. */
export const RUN_FINISHED_SIGNAL = "runFinished";

/** #383: the ids of the runs the schedule holds, waiting, working or parked: what the sweep asks (ADR-0034). */
export const SCHEDULED_RUNS_QUERY = "scheduledRuns";

/**
 * #383: the schedule's answer to `runResume`, sent to the run: it may work again. #386: with the number of the wait it
 * ends, as `runResume` gave it.
 */
export const SLOT_GRANTED_SIGNAL = "slotGranted";

/**
 * #386: a person of the Room decided an approval the run waits for, with the approval's id; the run reads the decision
 * from the Postgres. Sent after the decision's commit, and again by the sweep when it may have been lost.
 */
export const APPROVAL_DECIDED_SIGNAL = "approvalDecided";

/**
 * #387: an active member of the Room stopped the run, with no arguments: who stopped it is on the run's row, written
 * under the Room's lock before the signal. Sent after that commit; a resend of the stop sends it again.
 */
export const STOP_RUN_SIGNAL = "stopRun";

export const runWorkflowId = (runId: string): string => toPublicId("run", runId);

export const agentQueueWorkflowId = (roomId: string, agentId: string): string =>
  `queue_${toPublicId("room", roomId)}_${toPublicId("agent", agentId)}`;

export const roomScheduleWorkflowId = (roomId: string): string => `schedule_${toPublicId("room", roomId)}`;

/**
 * What the queue of an agent receives and its run's workflow starts with: the run and who asked for it, whose
 * workspace scopes every read and write of the run (ADR-0009). Database ids, without prefix.
 */
export type RunRequest = {
  runId: string;
  roomId: string;
  agentId: string;
  workspaceId: string;
  requestedBy: string;
  role: "owner" | "manager" | "member";
  /** #233: the run this one repeats, for its spans and logs; only a run launched again by "Try again" has it. */
  retryOf?: string;
};

/**
 * #1043: one workflow per call of a Room, which takes the call's lines one at a time and decides, for each agent in
 * it, whether it speaks (the participation gate), and speaks the reply of the run it asks for. Its id is the call's.
 */
export const CALL_SESSION_WORKFLOW = "callSessionWorkflow";
/** #1043: a line of the call was written to the Room's log at `seq`; the workflow reads it from the Postgres. */
export const CALL_LINE_SIGNAL = "callLine";
/** #1043: the call ended; the workflow ends once it has spoken what it was speaking. */
export const CALL_ENDED_SIGNAL = "callEnded";
/** #1217: the voice bridge finished saying the reply of this run (its id), to the end or cut by a person. */
export const CALL_SPEECH_ENDED_SIGNAL = "callSpeechEnded";
export const callSessionWorkflowId = (callId: string): string => `session_${toPublicId("call", callId)}`;
/** #1043: what the call's workflow starts with; database ids, without prefix. */
export type CallSessionStart = { callId: string; workspaceId: string; joinAt?: number };
