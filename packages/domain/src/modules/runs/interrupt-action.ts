import { toPublicId } from "@agora/contracts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { type ActDeps, type ActionResult, finished, INTERRUPTED, recorded, requireApproval } from "./action-end.ts";
import { transitionApproval } from "./approvals.repo.ts";
import { findRun } from "./runs.repo.ts";

/**
 * #386 (ADR-0069): the execution of the approved action stopped with its worker, or Temporal gave it up: whatever it
 * did is not known, and it is never tried again. `approved | executing → interrupted`, by a compare-and-set; an action
 * that ended before keeps how it ended.
 */
export async function interruptAction(
  deps: ActDeps,
  auth: AuthContext,
  input: { runId: string; approvalId: string },
): Promise<Result<ActionResult, { code: "run_not_found" }>> {
  const run = await findRun(deps.db, auth, input.runId);
  if (!run) return err({ code: "run_not_found" });
  const moved = await deps.db.transaction(async (tx) => {
    for (const from of ["executing", "approved"] as const) {
      if (await transitionApproval(tx, auth, { approvalId: input.approvalId, from, to: "interrupted" })) return true;
    }
    return false;
  });
  if (moved) {
    deps.logger.warn("action executed", {
      approvalId: toPublicId("approval", input.approvalId),
      runId: toPublicId("run", run.id),
      status: "interrupted",
    });
    return ok(await finished(deps, auth, run, input.approvalId, "interrupted", INTERRUPTED));
  }
  return ok(
    await recorded(deps, auth, run, input.approvalId, (await requireApproval(deps.db, auth, input.approvalId)).status),
  );
}
