import { toPublicId } from "@agora/contracts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok } from "../../platform/result.ts";
import { announceAttention, appendEvent } from "../rooms/index.ts";
import type { ActDeps } from "./action-end.ts";
import { findApproval, transitionApproval } from "./approvals.repo.ts";
import { approvalExpiredEventId } from "./run-event-id.ts";

/**
 * #386 (P9): nobody decided the approval in its time: `approval.expired`, by the system, and the transition
 * `pending → expired` commit together under the Room's lock. A decision that came first stands, and nothing is written.
 */
export async function expireApproval(
  deps: ActDeps,
  auth: AuthContext,
  input: { approvalId: string },
): Promise<{ expired: boolean; waitedMs: number; noticed: number }> {
  const found = await findApproval(deps.db, auth, input.approvalId);
  if (!found) throw new Error("An approval a run waits for was not found");
  const written = await appendEvent<{ code: "approval_not_pending" }>(
    deps,
    auth,
    {
      roomId: found.roomId,
      eventId: approvalExpiredEventId(found.id),
      type: "approval.expired",
      author: { type: "system" },
      payload: { approvalId: found.id, runId: found.runId },
    },
    {
      // The system expires what nobody decided in time (ADR-0030).
      authorize: async () => ok(undefined),
      change: async (tx) =>
        (await transitionApproval(tx, auth, { approvalId: found.id, from: "pending", to: "expired" })).moved
          ? ok(undefined)
          : err({ code: "approval_not_pending" }),
    },
  );
  const waitedMs = Math.max(deps.clock.now().getTime() - found.createdAt.getTime(), 0);
  const expired = written.ok && !written.value.resent;
  if (expired) {
    // ADR-0014: ids only.
    deps.logger.info("approval decided", {
      approvalId: toPublicId("approval", found.id),
      runId: toPublicId("run", found.runId),
      roomId: toPublicId("room", found.roomId),
      decision: "expired",
      waitedMs,
    });
  }
  // #388: the Room's pending approvals changed, for every active member's list of Rooms.
  const noticed = expired ? await announceAttention(deps, auth, found.roomId) : 0;
  return { expired, waitedMs, noticed };
}
