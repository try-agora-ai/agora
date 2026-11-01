import type { ActivityOptions } from "@temporalio/workflow";

// #709 (d), ADR-0084: how the draft's rewrite runs its activity. Apart from the workflow, so a test outside Temporal's
// sandbox reads it.

/**
 * One attempt: the person, who waits, asks again. The model has 20 s; the activity ends before the API's 30 s wait,
 * so the API hears the timeout as a rewrite that did not come.
 */
export const DRAFT_REWRITE_ACTIVITY = {
  startToCloseTimeout: "25 seconds",
  retry: { maximumAttempts: 1 },
} as const satisfies ActivityOptions;
