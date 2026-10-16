import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { changeRunState } from "./change-run-state.ts";
import { findRun, type RunOutcome, type RunRecord } from "./runs.repo.ts";

type EndDeps = Pick<Deps, "db" | "redis" | "clock" | "logger">;

/** The run is done: what it ended with, and whether an earlier call had already ended it. */
export type Ended = { outcome: RunOutcome; resent: boolean };

/**
 * The run ends without posting, and says why (#19): the reason is recorded in the run, never its content. Ends the
 * agent's writing. Repeating it answers how the run ended, `resent`.
 */
export async function endRunWithoutReply(
  deps: EndDeps,
  auth: AuthContext,
  input: { runId: string; outcome: "requester_lost_access" | "agent_not_in_room" },
): Promise<Result<Ended, { code: "run_not_found" }>> {
  const run = await findRun(deps.db, auth, input.runId);
  if (!run) return err({ code: "run_not_found" });
  return endRun(deps, auth, run, input.outcome);
}

/** Moves the run to done with `outcome`, for a run that posts nothing; `postRunReply` ends a held reply here too. */
export async function endRun(
  deps: EndDeps,
  auth: AuthContext,
  run: RunRecord,
  outcome: Exclude<RunOutcome, "posted">,
): Promise<Result<Ended, { code: "run_not_found" }>> {
  const ended = await changeRunState(deps, auth, { runId: run.id, status: "done", outcome });
  if (!ended.ok && ended.error.code === "run_not_found") return err(ended.error);
  const done = await findRun(deps.db, auth, run.id);
  if (done?.status !== "done" || done.outcome === null) throw new Error("An ended run is not done");
  return ok({ outcome: done.outcome, resent: !ended.ok || done.outcome !== outcome });
}
