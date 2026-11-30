import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { errorFields } from "../../platform/logger.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findOperationAccess, findToolAccountMode } from "../library/index.ts";
import { canDecideApproval, canMakeApprovalRule } from "../policy/index.ts";
import {
  announceAttention,
  appendEvent,
  insertApprovalEntry,
  type RoomNotFound,
  requireRoomAccess,
} from "../rooms/index.ts";
import { insertApprovalRule } from "./approval-rules.repo.ts";
import { findApproval, transitionApproval } from "./approvals.repo.ts";
import { findRun } from "./runs.repo.ts";

type DecideApprovalError =
  | RoomNotFound
  | { code: "approval_not_found" }
  | { code: "cannot_decide_approval" }
  | { code: "cannot_make_approval_rule" }
  | { code: "approval_not_pending" }
  | { code: "approval_expired" }
  | { code: "event_id_conflict" }
  | { code: "room_archived" };

/**
 * #386 (P9, E5 of epic #4): an active member of the Room approves or declines the write an agent's run asked for
 * (`canDecideApproval`); who asked for the run may too. `approval.approved` or `approval.declined` by who decided, the
 * approval's transition `pending → approved | declined` and the entry of the log of audit commit together under the
 * Room's lock; the transition moves only a pending approval still in its time, so of two people deciding at once one
 * decides, and the other is told `approval_not_pending`; past its time, `approval_expired`. Who does not read the Room
 * gets `room_not_found`, as for an approval that does not exist; an Owner who only reads it, `cannot_decide_approval`.
 * ADR-0069: the time of the decision is read once the Room is locked, so a decision that waited on the lock past the
 * approval's time is `approval_expired`; and its idempotency key is the approval with the `eventId`: a resend of the
 * decision of another approval is `event_id_conflict`, and decides nothing.
 *
 * After the commit the run is told, and so on a resend of the same `eventId`: a decision the run did not hear is sent
 * again, by the resend or by the worker's sweep (`resendUnheardDecisions`); the request still succeeds when it fails.
 */
export async function decideApproval(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger" | "runLauncher">,
  auth: AuthContext,
  input: {
    roomId: string;
    approvalId: string;
    eventId: string;
    decision: "approve" | "decline";
    /** Launch pack: why a decline, which the agent reads in place of the action's result. */
    reason?: string | undefined;
    /** Launch pack (ADR-0119): "Always allow" with the approval, in this Room or in every Room. */
    alwaysAllow?: "room" | "everywhere" | undefined;
  },
  /** #626: the requester connected their own account, which alone approves a request for it. */
  options: { byConnection?: boolean } = {},
): Promise<
  Result<
    { decided: boolean; decision: "approved" | "declined"; waitedMs: number; noticed: number },
    DecideApprovalError
  >
> {
  const found = await findApproval(deps.db, auth, input.approvalId);
  if (!found || found.roomId !== input.roomId) {
    // An approval of another Room reads the same as one that does not exist, once the Room itself may be read.
    const access = await requireRoomAccess(deps, auth, input.roomId);
    return access.ok ? err({ code: "approval_not_found" }) : access;
  }
  const to = input.decision === "approve" ? "approved" : "declined";
  const reason = to === "declined" ? input.reason?.trim().slice(0, 500) || undefined : undefined;
  const scope = to === "approved" ? input.alwaysAllow : undefined;
  // ADR-0119: the rule's id is known before the lock, for the event; the row is written only with the approval.
  const ruleId = scope === undefined ? undefined : uuidv7(deps.clock.now());
  const run = scope === undefined ? undefined : await findRun(deps.db, auth, found.runId);
  if (scope !== undefined && !run) throw new Error("An approval's run was not found");
  // Read under the Room's lock, in `change`; a resend, which does not get there, reads it after.
  let at: Date | undefined;
  const outcome = await appendEvent<DecideApprovalError>(
    deps,
    auth,
    {
      roomId: input.roomId,
      eventId: input.eventId,
      author: { type: "user", id: auth.userId },
      ...(to === "approved"
        ? {
            type: "approval.approved" as const,
            payload: {
              approvalId: found.id,
              runId: found.runId,
              ...(ruleId !== undefined && scope !== undefined ? { rule: { ruleId, scope } } : {}),
            },
          }
        : {
            type: "approval.declined" as const,
            payload: { approvalId: found.id, runId: found.runId, ...(reason !== undefined ? { reason } : {}) },
          }),
    },
    {
      // ADR-0030: the permission comes first under the lock, with the place the person has in the Room now.
      authorize: async (tx) => {
        const access = await requireRoomAccess({ db: tx, logger: deps.logger }, auth, input.roomId);
        if (!access.ok) return access;
        // #625 (D2): a write with a person's own account is theirs alone to decide: who asked for the run.
        const personal = (await findToolAccountMode(tx, auth, found.toolId)) === "personal";
        const accountOwner = personal ? ((await findRun(tx, auth, found.runId))?.requestedBy ?? null) : null;
        if (personal && accountOwner === null) throw new Error("An approval's run was not found");
        // #626 (ADR-0078): a request for the requester's own account is approved by their connecting it alone.
        if (
          !canDecideApproval({ type: "user", userId: auth.userId }, access.value, {
            accountOwner,
            kind: found.kind,
            decision: input.decision,
            byConnection: options.byConnection,
          })
        ) {
          return err({ code: "cannot_decide_approval" });
        }
        // ADR-0119: "Always allow" only by who could approve this write, never for someone else's own account;
        // ADR-0168, never for a sensitive operation.
        const sensitive =
          scope !== undefined &&
          (await findOperationAccess(tx, auth, { toolId: found.toolId, operation: found.operation })) === "sensitive";
        if (
          scope !== undefined &&
          !canMakeApprovalRule({ type: "user", userId: auth.userId }, access.value, {
            accountOwner,
            kind: found.kind,
            sensitive,
          })
        ) {
          return err({ code: "cannot_make_approval_rule" });
        }
        // #439: an archived Room decides nothing; what is pending there is #440's to cancel.
        return access.value.archived ? err({ code: "room_archived" }) : ok(undefined);
      },
      change: async (tx) => {
        const now = deps.clock.now();
        at = now;
        const decision = await transitionApproval(tx, auth, {
          approvalId: found.id,
          from: "pending",
          to,
          at: now,
          reason,
        });
        if (decision.moved) {
          if (ruleId !== undefined && run !== undefined) {
            await insertApprovalRule(tx, auth, {
              id: ruleId,
              agentId: run.agentId,
              toolId: found.toolId,
              operation: found.operation,
              // #1407: for the revision of the operation the person approved, not whatever is in force by now.
              operationRevisionId: found.operationRevisionId,
              roomId: scope === "room" ? found.roomId : null,
              createdBy: auth.userId,
              createdAt: now,
            });
          }
          await insertApprovalEntry(tx, auth, {
            id: uuidv7(now),
            type: to === "approved" ? "approval.approved" : "approval.declined",
            roomId: found.roomId,
            runId: found.runId,
            createdAt: now,
          });
          return ok(undefined);
        }
        const current = decision.approval;
        const lapsed = current.status === "pending" && current.expiresAt.getTime() <= now.getTime();
        return current.status === "expired" || lapsed
          ? err({ code: "approval_expired" })
          : err({ code: "approval_not_pending" });
      },
    },
  );
  if (!outcome.ok) return outcome;
  // A resend has the type and the author of the stored event (`appendEvent`); it must be this approval's too.
  const { event } = outcome.value;
  const decided = event.type === "approval.approved" || event.type === "approval.declined";
  if (!decided || event.payload.approvalId !== found.id) return err({ code: "event_id_conflict" });
  const ids = {
    approvalId: toPublicId("approval", found.id),
    runId: toPublicId("run", found.runId),
    roomId: toPublicId("room", found.roomId),
  };
  const waitedMs = Math.max((at ?? deps.clock.now()).getTime() - found.createdAt.getTime(), 0);
  if (!outcome.value.resent) {
    // ADR-0014: ids, the decision and how long it waited.
    deps.logger.info("approval decided", {
      ...ids,
      userId: toPublicId("user", auth.userId),
      decision: to,
      waitedMs,
      ...(scope !== undefined ? { alwaysAllow: scope } : {}),
    });
  }
  try {
    await deps.runLauncher.tellDecision({ runId: found.runId, approvalId: found.id });
  } catch (error) {
    // The decision is stored: the worker's sweep tells the run again.
    deps.logger.warn("approval decision not told to the run", { ...ids, ...errorFields(error) });
  }
  // #388: the Room's pending approvals changed, for every active member's list of Rooms; a resend changed nothing.
  // #626: a request for an account is not counted there.
  const noticed =
    outcome.value.resent || found.kind === "account" ? 0 : await announceAttention(deps, auth, found.roomId);
  return ok({ decided: !outcome.value.resent, decision: to, waitedMs, noticed });
}
