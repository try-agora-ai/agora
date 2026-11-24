import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { ok, type Result } from "../../platform/result.ts";
import { workingRunLimitOf } from "../billing/index.ts";
import { changeRunState } from "./change-run-state.ts";
import { findRun } from "./runs.repo.ts";

/**
 * The run its Room's schedule started begins working, as `changeRunState` moves it (`resent` when it already was); or,
 * #387, it was removed from the queue before, and never works: `removed`, with nothing written. #1369 (ADR-0164): or
 * as many Runs of the workspace work as its limit allows: it stays queued (`waiting`), with nothing written, and the
 * caller asks again later.
 */
export async function startRunWorking(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger" | "billing">,
  auth: AuthContext,
  input: { runId: string },
): Promise<
  Result<
    { removed: true } | { removed: false; waiting: true } | { removed: false; waiting: false; resent: boolean },
    { code: "run_not_found" } | { code: "run_not_in_state" }
  >
> {
  const workingLimit = await workingRunLimitOf(deps, auth);
  const moved = await changeRunState(deps, auth, { runId: input.runId, status: "working", workingLimit });
  if (moved.ok) return ok({ removed: false, waiting: false, resent: moved.value.resent });
  if (moved.error.code === "workspace_at_limit") {
    // ADR-0014: ids and the reason only. The source of the count of starts deferred by reason.
    deps.logger.info("run start deferred", {
      runId: toPublicId("run", input.runId),
      reason: "workspace_working_limit",
    });
    return ok({ removed: false, waiting: true });
  }
  if (moved.error.code === "run_not_in_state") {
    const run = await findRun(deps.db, auth, input.runId);
    if (run?.outcome === "removed_from_queue") return ok({ removed: true });
  }
  return { ok: false, error: moved.error };
}
