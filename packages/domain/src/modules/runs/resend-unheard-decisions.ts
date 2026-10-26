import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import { errorFields } from "../../platform/logger.ts";
import { dangerouslyFindUnheardDecisionsAcrossWorkspaces } from "./approvals.repo.ts";

/** Decisions are read this many at a time, the oldest first. */
const PAGE_SIZE = 100;

/**
 * #386 (E5 of epic #4): tells again each run that still waits for an approval decided `decidedForMs` ago: the API tells
 * it right after the decision's commit, and that can be lost (Temporal out of reach, the API stopped in between). A run
 * that heard it already, or no longer waits for it, ignores it. It reads every workspace, without anyone acting in one,
 * and logs ids only (ADR-0014). Returns how many it told.
 */
export async function resendUnheardDecisions(
  deps: Pick<Deps, "db" | "clock" | "logger" | "runLauncher">,
  input: { decidedForMs: number },
): Promise<number> {
  const before = new Date(deps.clock.now().getTime() - input.decidedForMs);
  let after: { decidedAt: Date; approvalId: string } | undefined;
  let told = 0;
  for (;;) {
    const page = await dangerouslyFindUnheardDecisionsAcrossWorkspaces(deps.db, { before, after, limit: PAGE_SIZE });
    for (const decision of page) {
      after = { decidedAt: decision.decidedAt, approvalId: decision.approvalId };
      const fields = {
        approvalId: toPublicId("approval", decision.approvalId),
        runId: toPublicId("run", decision.runId),
        workspaceId: toPublicId("workspace", decision.workspaceId),
      };
      try {
        await deps.runLauncher.tellDecision({ runId: decision.runId, approvalId: decision.approvalId });
        told += 1;
        deps.logger.info("approval decision told again", fields);
      } catch (error) {
        deps.logger.warn("approval decision not told to the run", { ...fields, ...errorFields(error) });
      }
    }
    if (page.length < PAGE_SIZE) return told;
  }
}
