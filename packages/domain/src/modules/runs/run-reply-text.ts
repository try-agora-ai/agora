import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { findEventByEventId } from "../rooms/index.ts";
import { replyEventId } from "./run-event-id.ts";
import { findRun, findRunStartedAt } from "./runs.repo.ts";

/** #1217 (call-latency): when the reply's run was asked for, began working and posted, for the hops of a spoken reply. */
type RunReplyTimes = { triggerSeq: number; queuedAt: Date; startedAt: Date | null; postedAt: Date };

/**
 * #1043: where a run is, for the call that waits to speak its reply: still at work, replied with this text, or ended
 * without a reply (failed, stopped, limit reached). The text is read from the Room's log, as it was posted.
 */
export async function readRunReplyText(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  runId: string,
): Promise<{ status: "working" } | ({ status: "replied"; text: string } & RunReplyTimes) | { status: "ended" }> {
  const run = await findRun(deps.db, auth, runId);
  if (!run) return { status: "ended" };
  const reply = await findEventByEventId(deps.db, auth, run.roomId, replyEventId(runId));
  if (reply?.type === "message.posted") {
    return {
      status: "replied",
      text: reply.payload.text,
      triggerSeq: run.triggerSeq,
      queuedAt: run.createdAt,
      startedAt: await findRunStartedAt(deps.db, auth, runId),
      postedAt: reply.createdAt,
    };
  }
  return run.status === "queued" || run.status === "working" || run.status === "awaiting_approval"
    ? { status: "working" }
    : { status: "ended" };
}
