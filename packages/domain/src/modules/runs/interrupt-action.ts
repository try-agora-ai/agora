import { toPublicId } from "@agora/contracts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { lockRoom } from "../rooms/index.ts";
import { type ActDeps, type ActionResult, finished, INTERRUPTED, recorded } from "./action-end.ts";
import { transitionApproval } from "./approvals.repo.ts";
import { findRun } from "./runs.repo.ts";

/**
 * #386 (ADR-0069): the execution of the approved action stopped with its worker, or Temporal gave it up: whatever it
 * did is not known, and it is never tried again. `approved | executing → interrupted`; an action that ended before
 * keeps how it ended, and the answer is the state the database returned. #493: under the Room's lock, which an
 * execution takes to begin, `executing` first, the Tool called, and then `approved`, never begun: the two cannot swap
 * between them, and `action.finished` says which one it was.
 */
export async function interruptAction(
  deps: ActDeps,
  auth: AuthContext,
  input: { runId: string; approvalId: string },
): Promise<Result<ActionResult, { code: "run_not_found" }>> {
  const run = await findRun(deps.db, auth, input.runId);
  if (!run) return err({ code: "run_not_found" });
  const { moved, approval, toolCalled } = await deps.db.transaction(async (tx) => {
    await lockRoom(tx, auth, run.roomId);
    const during = await transitionApproval(tx, auth, {
      approvalId: input.approvalId,
      from: "executing",
      to: "interrupted",
    });
    const transitioned = during.moved
      ? during
      : await transitionApproval(tx, auth, { approvalId: input.approvalId, from: "approved", to: "interrupted" });
    // Thrown in the transaction, so another run's approval is not left moved.
    if (transitioned.approval.runId !== run.id) throw new Error("An action was interrupted without its run's approval");
    return { ...transitioned, toolCalled: during.moved };
  });
  if (moved) {
    deps.logger.warn("action executed", {
      approvalId: toPublicId("approval", input.approvalId),
      runId: toPublicId("run", run.id),
      status: approval.status,
    });
    return ok(await finished(deps, auth, run, input.approvalId, "interrupted", INTERRUPTED, toolCalled));
  }
  return ok(await recorded(deps, auth, run, input.approvalId, approval.status));
}
