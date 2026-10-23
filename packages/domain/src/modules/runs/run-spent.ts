import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { RunSpent } from "./run-budget.ts";
import { findRunSpent } from "./runs.repo.ts";

/**
 * #305: what the run spent before this model's turn, the generations it redid included. A redone generation is a new
 * turn, with no heartbeat of the ones before: it starts from this, so the redos share the run's limits (ADR-0036)
 * instead of multiplying them. Nothing for a run not in the workspace, whose turn ends `run_not_found`.
 */
export async function runSpentSoFar(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  input: { runId: string },
): Promise<{ spent: RunSpent; unknownUsageCalls: number }> {
  return (
    (await findRunSpent(deps.db, auth, input.runId)) ?? {
      spent: { steps: 0, activeMs: 0, costMicroUsd: 0 },
      unknownUsageCalls: 0,
    }
  );
}
