import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { isRunCancellation, isRunFailure, isRunLimit, type RunFailure, type RunLimit } from "../rooms/index.ts";
import { changeRunState } from "./change-run-state.ts";
import type { RunSpent } from "./run-budget.ts";
import { findRun, type RunOutcome, type RunRecord, recordRunSpent } from "./runs.repo.ts";

type EndDeps = Pick<Deps, "db" | "redis" | "clock" | "logger">;

/** The run finished: what it ended with, and whether an earlier call had already ended it. */
export type Ended = { outcome: RunOutcome; resent: boolean };

/**
 * The run ends without posting, and says why: done, when whoever asked lost the Room or the agent left it (#19);
 * limit_reached or failed, with the limit or the failure (#20); cancelled before it wrote anything (#37). The reason
 * is recorded in the run, never its content.
 * Ends the agent's writing. Repeating it answers how the run ended, `resent`.
 *
 * #37: `spent` is what the model's last attempt held in its heartbeat when its worker died, a call open counted in
 * `unknownUsageCalls`: that attempt never wrote it, and no attempt comes after it to do so.
 */
export async function endRunWithoutReply(
  deps: EndDeps,
  auth: AuthContext,
  input: {
    runId: string;
    outcome: "requester_lost_access" | "agent_not_in_room" | RunLimit | RunFailure | "nothing_posted";
    spent?: { spent: RunSpent; unknownUsageCalls: number } | undefined;
  },
): Promise<Result<Ended, { code: "run_not_found" }>> {
  const run = await findRun(deps.db, auth, input.runId);
  if (!run) return err({ code: "run_not_found" });
  if (input.spent) {
    await recordRunSpent(deps.db, auth, { runId: run.id, inputTokens: 0, outputTokens: 0, ...input.spent });
  }
  return endRun(deps, auth, run, input.outcome);
}

/** Moves the run to its final state for `outcome`, for a run that posts nothing; `postRunReply` ends a held reply here. */
export async function endRun(
  deps: EndDeps,
  auth: AuthContext,
  run: RunRecord,
  outcome: Exclude<RunOutcome, "posted" | "partial_posted">,
): Promise<Result<Ended, { code: "run_not_found" }>> {
  const ended = await changeRunState(
    deps,
    auth,
    isRunLimit(outcome)
      ? { runId: run.id, status: "limit_reached", outcome }
      : isRunFailure(outcome)
        ? { runId: run.id, status: "failed", outcome }
        : isRunCancellation(outcome)
          ? { runId: run.id, status: "cancelled", outcome }
          : { runId: run.id, status: "done", outcome },
  );
  if (!ended.ok && ended.error.code === "run_not_found") return err(ended.error);
  const finished = await findRun(deps.db, auth, run.id);
  if (finished === undefined || finished.outcome === null) throw new Error("An ended run is not finished");
  return ok({ outcome: finished.outcome, resent: !ended.ok || ended.value.resent || finished.outcome !== outcome });
}
