import type { ActivityOptions } from "@temporalio/workflow";

// #1328: how the turn of a Room's agents runs its activity. Apart from the workflow, so a test outside Temporal's
// sandbox reads it.

/**
 * Two attempts: a second one after a lost connection finds the run the first queued and decides nothing again. The
 * judge has 5 s; past a minute the moment of the message has passed.
 */
export const CHAT_TURN_ACTIVITY = {
  startToCloseTimeout: "1 minute",
  retry: { initialInterval: "2 seconds", maximumAttempts: 2 },
} as const satisfies ActivityOptions;
