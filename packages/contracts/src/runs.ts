import { toPublicId } from "./ids.ts";

// The names that whoever starts a run and the worker that executes it must agree on (#18). Pure values only:
// the workflow code imports this file.

/** The task queue of the run worker, apart from any other worker's. */
export const RUN_TASK_QUEUE = "agent-runs";

/** The workflow of one run of an agent. Its id is the run's id (`run_…`). */
export const RUN_WORKFLOW = "agentRunWorkflow";

/** The queue of the runs of one agent in one Room (ADR-0034): every run enters through it. */
export const AGENT_QUEUE_WORKFLOW = "agentQueueWorkflow";

/** The signal that puts a run in its agent's queue. */
export const ENQUEUE_RUN_SIGNAL = "enqueueRun";

export const runWorkflowId = (runId: string): string => toPublicId("run", runId);

export const agentQueueWorkflowId = (roomId: string, agentId: string): string =>
  `queue_${toPublicId("room", roomId)}_${toPublicId("agent", agentId)}`;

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
  role: "owner" | "member";
  /** #233: the run this one repeats, for its spans and logs; only a run launched again by "Try again" has it. */
  retryOf?: string;
};
