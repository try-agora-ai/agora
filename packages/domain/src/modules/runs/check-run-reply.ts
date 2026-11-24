import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import type { AgentUsage } from "../../ports/agent-runtime.ts";
import { type OutputChecker, OutputCheckerError } from "../../ports/output-checker.ts";
import { recordModelUsage } from "../billing/index.ts";
import { insertOutputCheckEntry, type OutputCheckEntry } from "../rooms/index.ts";
import { citeSources, type RetrievedSource } from "./citations.ts";
import { findRun } from "./runs.repo.ts";

type CheckDeps = Pick<Deps, "db" | "clock" | "logger" | "billing"> & { outputChecker: OutputChecker };

/** How the check went: the entry for the log of audit, and whether it was written. */
export type OutputCheckOutcome = OutputCheckEntry & {
  /** False when the failure was left for the next attempt, or the run had its verdict already: nothing was written. */
  recorded: boolean;
};

/**
 * #302, ADR-0057: the Output Checker, in shadow, scores the reply the run posted against the chunks its searches gave
 * the model, and the verdict goes to the log of audit: `output_check.passed` (supported), `output_check.flagged`
 * (unsupported), or `output_check.failed` when it errs or outlasts `timeoutMs`. Nothing of it reaches the Room, and
 * the run is not touched: it is done, posted, before this starts.
 *
 * A failure is written only on the `lastAttempt`; before it the caller tries again. The text of the reply and of the
 * chunks goes to the classifier only: never to a log line, nor to the outcome.
 */
export async function checkRunReply(
  deps: CheckDeps,
  auth: AuthContext,
  input: {
    runId: string;
    text: string;
    sources: RetrievedSource[];
    timeoutMs: number;
    lastAttempt: boolean;
    /** #1338: the Temporal attempt of the check, the key of its usage event; a fresh id without one. */
    attempt?: string;
  },
): Promise<Result<OutputCheckOutcome, { code: "run_not_found" }>> {
  const run = await findRun(deps.db, auth, input.runId);
  if (!run) return err({ code: "run_not_found" });
  // What the Room shows: each mark points at its citation's number, as `postRunReply` wrote it.
  const reply = citeSources(input.text, input.sources).text;
  const signal = AbortSignal.timeout(input.timeoutMs);
  const startedAt = deps.clock.now().getTime();
  const elapsed = () => deps.clock.now().getTime() - startedAt;
  let entry: OutputCheckEntry;
  // #1338: what the check's call cost, also when its answer was refused: the provider charged it.
  let used: AgentUsage | undefined;
  try {
    const answer = await deps.outputChecker.check(
      { reply, sources: input.sources.map((source) => source.snippet) },
      { signal },
    );
    used = answer.usage;
    const type = answer.verdict === "supported" ? "output_check.passed" : "output_check.flagged";
    entry = { type, score: answer.score, latencyMs: elapsed(), reason: null };
  } catch (error) {
    if (error instanceof OutputCheckerError) used = error.usage;
    // ADR-0014: the error is not logged; its message could quote what the provider read.
    entry = {
      type: "output_check.failed",
      score: null,
      latencyMs: elapsed(),
      reason: signal.aborted ? "timeout" : "error",
    };
  }
  const fields = { runId: toPublicId("run", run.id), type: entry.type, latencyMs: entry.latencyMs };
  // #1338: the check's call is a use of the Run's workspace, outside the Run: never debited from the Run itself.
  if (used !== undefined) {
    await recordModelUsage(deps, auth, {
      source: "output_checker",
      subject: fields.runId,
      attempt: input.attempt ?? uuidv7(deps.clock.now()),
      call: 1,
      model: deps.outputChecker.model,
      usage: used,
      runId: run.id,
      agentId: run.agentId,
      roomId: run.roomId,
      requestedBy: run.requestedBy,
    });
  }
  if (entry.type === "output_check.failed" && !input.lastAttempt) {
    deps.logger.warn("output check failed, trying again", { ...fields, reason: entry.reason });
    return ok({ ...entry, recorded: false });
  }
  const now = deps.clock.now();
  const recorded = await insertOutputCheckEntry(deps.db, auth, {
    ...entry,
    id: uuidv7(now),
    roomId: run.roomId,
    runId: run.id,
    createdAt: now,
  });
  deps.logger.info("output check recorded", { ...fields, score: entry.score, reason: entry.reason, recorded });
  return ok({ ...entry, recorded });
}
