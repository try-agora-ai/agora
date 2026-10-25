import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { errorFields } from "../../platform/logger.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { canDecideApproval } from "../policy/index.ts";
import { appendEvent, insertApprovalEntry, type RoomNotFound, requireRoomAccess } from "../rooms/index.ts";
import { findApproval, markApprovalDecided } from "./approvals.repo.ts";

type DecideApprovalError =
  | RoomNotFound
  | { code: "approval_not_found" }
  | { code: "cannot_decide_approval" }
  | { code: "approval_not_pending" }
  | { code: "approval_expired" }
  | { code: "event_id_conflict" };

/**
 * #386 (P9, E5 of epic #4): an active member of the Room approves or declines the write an agent's run asked for
 * (`canDecideApproval`); who asked for the run may too. `approval.approved` or `approval.declined` by who decided, the
 * approval's transition `pending → approved | declined` and the entry of the log of audit commit together under the
 * Room's lock; the transition moves only a pending approval still in its time, so of two people deciding at once one
 * decides, and the other is told `approval_not_pending`; past its time, `approval_expired`. Who does not read the Room
 * gets `room_not_found`, as for an approval that does not exist; an Owner who only reads it, `cannot_decide_approval`.
 *
 * After the commit the run is told, and so on a resend of the same `eventId`: a decision the run did not hear is sent
 * again, by the resend or by the worker's sweep (`resendUnheardDecisions`); the request still succeeds when it fails.
 */
export async function decideApproval(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger" | "runLauncher">,
  auth: AuthContext,
  input: { roomId: string; approvalId: string; eventId: string; decision: "approve" | "decline" },
): Promise<Result<{ decided: boolean; decision: "approved" | "declined"; waitedMs: number }, DecideApprovalError>> {
  const found = await findApproval(deps.db, auth, input.approvalId);
  if (!found || found.roomId !== input.roomId) {
    // An approval of another Room reads the same as one that does not exist, once the Room itself may be read.
    const access = await requireRoomAccess(deps, auth, input.roomId);
    return access.ok ? err({ code: "approval_not_found" }) : access;
  }
  const to = input.decision === "approve" ? "approved" : "declined";
  const at = deps.clock.now();
  const outcome = await appendEvent<DecideApprovalError>(
    deps,
    auth,
    {
      roomId: input.roomId,
      eventId: input.eventId,
      ...(to === "approved" ? { type: "approval.approved" as const } : { type: "approval.declined" as const }),
      author: { type: "user", id: auth.userId },
      payload: { approvalId: found.id, runId: found.runId },
    },
    {
      // ADR-0030: the permission comes first under the lock, with the place the person has in the Room now.
      authorize: async (tx) => {
        const access = await requireRoomAccess({ db: tx, logger: deps.logger }, auth, input.roomId);
        if (!access.ok) return access;
        return canDecideApproval({ type: "user", userId: auth.userId }, access.value)
          ? ok(undefined)
          : err({ code: "cannot_decide_approval" });
      },
      change: async (tx) => {
        if (await markApprovalDecided(tx, auth, { approvalId: found.id, to, at })) {
          await insertApprovalEntry(tx, auth, {
            id: uuidv7(at),
            type: to === "approved" ? "approval.approved" : "approval.declined",
            roomId: found.roomId,
            runId: found.runId,
            createdAt: at,
          });
          return ok(undefined);
        }
        const current = await findApproval(tx, auth, found.id);
        const lapsed = current?.status === "pending" && current.expiresAt.getTime() <= at.getTime();
        return current?.status === "expired" || lapsed
          ? err({ code: "approval_expired" })
          : err({ code: "approval_not_pending" });
      },
    },
  );
  if (!outcome.ok) return outcome;
  const ids = {
    approvalId: toPublicId("approval", found.id),
    runId: toPublicId("run", found.runId),
    roomId: toPublicId("room", found.roomId),
  };
  const waitedMs = Math.max(at.getTime() - found.createdAt.getTime(), 0);
  if (!outcome.value.resent) {
    // ADR-0014: ids, the decision and how long it waited.
    deps.logger.info("approval decided", { ...ids, userId: toPublicId("user", auth.userId), decision: to, waitedMs });
  }
  try {
    await deps.runLauncher.tellDecision({ runId: found.runId, approvalId: found.id });
  } catch (error) {
    // The decision is stored: the worker's sweep tells the run again.
    deps.logger.warn("approval decision not told to the run", { ...ids, ...errorFields(error) });
  }
  return ok({ decided: !outcome.value.resent, decision: to, waitedMs });
}
