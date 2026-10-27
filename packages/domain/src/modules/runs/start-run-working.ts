import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { ok, type Result } from "../../platform/result.ts";
import { changeRunState } from "./change-run-state.ts";
import { findRun } from "./runs.repo.ts";

/**
 * The run its Room's schedule started begins working, as `changeRunState` moves it (`resent` when it already was); or,
 * #387, it was removed from the queue before, and never works: `removed`, with nothing written.
 */
export async function startRunWorking(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { runId: string },
): Promise<
  Result<
    { removed: true } | { removed: false; resent: boolean },
    { code: "run_not_found" } | { code: "run_not_in_state" }
  >
> {
  const moved = await changeRunState(deps, auth, { runId: input.runId, status: "working" });
  if (moved.ok) return ok({ removed: false, resent: moved.value.resent });
  if (moved.error.code === "run_not_in_state") {
    const run = await findRun(deps.db, auth, input.runId);
    if (run?.outcome === "removed_from_queue") return ok({ removed: true });
  }
  return moved;
}
