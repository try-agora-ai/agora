import { type ActivityFailure, ApplicationFailure, patched } from "@temporalio/workflow";
import type { SyncWorkflowStart } from "../ports/sync-launcher.ts";

// What the workflows of Notion's and Google Drive's syncs share. Workflow code: deterministic, no I/O.

/**
 * How a batch that reads the source or writes to the Core is retried: as the configuration says (#317), or, for a sync
 * started before the launcher carried it, as the workflow said then.
 */
export function batchRetry(input: SyncWorkflowStart) {
  const retry = input.retry ?? { maxAttempts: 12, initialMs: 5_000, maxMs: 600_000 };
  return {
    initialInterval: retry.initialMs,
    backoffCoefficient: 2,
    maximumInterval: retry.maxMs,
    maximumAttempts: retry.maxAttempts,
  };
}

/** #317: a delay under way, carried from one run to the next: how long the workflow slept before its last try. */
export type SyncDelay = { waitMs: number };

// #317: the most a delayed sync sleeps between two tries of its step, each try being a batch's whole retry policy.
const MAX_DELAY_MS = 60 * 60_000;

/** The code of why a batch failed: the type its activity gave, never the message. */
export function failureCode(error: ActivityFailure): string {
  return error.cause instanceof ApplicationFailure && error.cause.type ? error.cause.type : "unknown";
}

/**
 * #317: whether the batch's failure delays the sync instead of ending it. A failure the activity said would come back
 * the same (`nonRetryable`: a refusal of the Core, a table Notion cut) ends it; one it retried past its attempts (the
 * source or the Core down, a timeout) delays it. A sync that ended in error before #317 replays as it did.
 */
export function delays(error: ActivityFailure): boolean {
  return error.retryState === "MAXIMUM_ATTEMPTS_REACHED" && patched("sync-delayed-317");
}

/**
 * The next sleep of a delayed sync: the batch's longest wait between attempts at first, then twice the one before, up
 * to an hour.
 */
export function nextDelay(delay: SyncDelay | null, input: SyncWorkflowStart): SyncDelay {
  const first = batchRetry(input).maximumInterval;
  return { waitMs: Math.min(delay === null ? first : delay.waitMs * 2, MAX_DELAY_MS) };
}
