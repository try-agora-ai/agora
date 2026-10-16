import type { RunRecord } from "./runs.repo.ts";

/** What the gate decides about a reply ready in the run: it enters the Room, or the run holds it back. */
export type PostDecision = "release" | "hold";

/**
 * The Room Output Gate (#19, item 3): the one place between "reply ready in the run" and "post". Every reply of an
 * agent goes through it, and `postRunReply` is the only writer of one. Epic 1 releases everything; the real checks
 * (permissions and the origins of the content) come with the permissions epic.
 */
export function checkBeforePost(_run: RunRecord, _reply: { text: string }): PostDecision {
  return "release";
}
