import { toPublicId } from "@agora/contracts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { type ActDeps, type ActionResult, finished, INTERRUPTED, recorded } from "./action-end.ts";
import { transitionApproval } from "./approvals.repo.ts";
import { findRun } from "./runs.repo.ts";

/**
 * #386 (ADR-0069): the execution of the approved action stopped with its worker, or Temporal gave it up: whatever it
 * did is not known, and it is never tried again. `approved | executing → interrupted`, by one compare-and-set over
 * both, so it cannot fall between an execution's move from one to the other; an action that ended before keeps how it
 * ended, and the answer is the state the database returned.
 */
export async function interruptAction(
  deps: ActDeps,
  auth: AuthContext,
  input: { runId: string; approvalId: string },
): Promise<Result<ActionResult, { code: "run_not_found" }>> {
  const run = await findRun(deps.db, auth, input.runId);
  if (!run) return err({ code: "run_not_found" });
  const { moved, approval } = await deps.db.transaction(async (tx) => {
    const transitioned = await transitionApproval(tx, auth, {
      approvalId: input.approvalId,
      from: ["approved", "executing"],
      to: "interrupted",
    });
    // Thrown in the transaction, so another run's approval is not left moved.
    if (transitioned.approval.runId !== run.id) throw new Error("An action was interrupted without its run's approval");
    return transitioned;
  });
  if (moved) {
    deps.logger.warn("action executed", {
      approvalId: toPublicId("approval", input.approvalId),
      runId: toPublicId("run", run.id),
      status: approval.status,
    });
    return ok(await finished(deps, auth, run, input.approvalId, "interrupted", INTERRUPTED));
  }
  return ok(await recorded(deps, auth, run, input.approvalId, approval.status));
}
