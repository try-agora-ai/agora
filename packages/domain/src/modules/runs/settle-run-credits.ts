import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { settleRunCredits } from "../billing/index.ts";
import { findRun, type RunOutcome } from "./runs.repo.ts";

/** ADR-0151: the failures that are the provider's, whose Run gets its credits back. */
const PROVIDER_FAILURES: readonly RunOutcome[] = ["model_unavailable", "model_refused"];

/**
 * ADR-0151: a Run just ended: its reservation of credits goes back to the workspace, and a Run that failed because of
 * the model's provider gets back what its calls were debited. Once however often it is asked; nothing for a Run that
 * has not ended.
 */
export async function settleEndedRun(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  auth: AuthContext,
  input: { runId: string },
): Promise<void> {
  const run = await findRun(deps.db, auth, input.runId);
  if (!run || run.outcome === null) return;
  const refund = run.status === "failed" && PROVIDER_FAILURES.includes(run.outcome);
  await settleRunCredits(deps, auth, { runId: run.id, refund });
}
