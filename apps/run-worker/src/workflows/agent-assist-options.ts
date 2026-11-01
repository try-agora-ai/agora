import type { ActivityOptions } from "@temporalio/workflow";

// #761, ADR-0083: how Metis's answer runs its activity. Apart from the workflow, so a test outside Temporal's sandbox
// reads it.

/**
 * One attempt: the person, who waits, asks again. The model has 45 s; the activity ends before the API's 55 s wait,
 * so the API hears the timeout as an answer that did not come.
 */
export const AGENT_ASSIST_ACTIVITY = {
  startToCloseTimeout: "50 seconds",
  retry: { maximumAttempts: 1 },
} as const satisfies ActivityOptions;
