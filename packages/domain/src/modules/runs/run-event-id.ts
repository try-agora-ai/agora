import { nameBasedUuid } from "../../platform/ids.ts";

// The system writes a run's states, and every step that writes one may be retried (a resent message, a repeated
// activity). Their event_id comes from what the state is about, so a retry finds the event it already wrote
// (ADR-0010) instead of writing a second one.

/** The queued state: one per message and agent, the same key as the run's unique index. */
export const queuedEventId = (roomId: string, triggerSeq: number, agentId: string): string =>
  nameBasedUuid(`run.queued:${roomId}:${triggerSeq}:${agentId}`);

/**
 * The queued state of the run that repeats `runId` (#233): one per repeated run, so every click of "Try again", by
 * anyone, finds the run the first one launched.
 */
export const retryEventId = (runId: string): string => nameBasedUuid(`run.retry:${runId}`);

/** Every later state: one per run and state. */
export const stateEventId = (
  runId: string,
  status: "working" | "done" | "limit_reached" | "failed" | "cancelled",
): string => nameBasedUuid(`run.${status}:${runId}`);

/** The reply of a run (#19, item 4): one per run, so a repeated post finds the message it already wrote. */
export const replyEventId = (runId: string): string => nameBasedUuid(`run.reply:${runId}`);
