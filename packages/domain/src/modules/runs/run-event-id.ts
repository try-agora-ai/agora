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

/** #386: the run's request for an approval, one per wait of the run, which it numbers from 1. */
export const approvalRequestEventId = (runId: string, park: number): string =>
  nameBasedUuid(`approval.requested:${runId}:${park}`);

/** #386: the run's `awaiting_approval`, and its `working` again once it goes on, one of each per wait. */
export const parkedEventId = (runId: string, park: number): string =>
  nameBasedUuid(`run.awaiting_approval:${runId}:${park}`);
export const resumedEventId = (runId: string, park: number): string => nameBasedUuid(`run.resumed:${runId}:${park}`);

/** #386: the expiry of an approval, and how its action ended, one each. */
export const approvalExpiredEventId = (approvalId: string): string => nameBasedUuid(`approval.expired:${approvalId}`);
export const actionFinishedEventId = (approvalId: string): string => nameBasedUuid(`action.finished:${approvalId}`);

/** #387: the approval of a run a person stopped, cancelled once. */
export const approvalCancelledEventId = (approvalId: string): string =>
  nameBasedUuid(`approval.cancelled:${approvalId}`);
