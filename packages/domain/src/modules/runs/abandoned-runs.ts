import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import { errorFields } from "../../platform/logger.ts";
import { findActiveRole } from "../identity/index.ts";
import { endRunWithoutReply } from "./end-run-without-reply.ts";
import { dangerouslyFindRunsAcrossWorkspaces, type RunCursor } from "./runs.repo.ts";

/** Abandoned runs are read this many at a time, the oldest first. */
const PAGE_SIZE = 100;

/**
 * #1116: ends as failed, with `timeout`, each run still working `workingForMs` after it began: far past its own limits
 * (RUN_MAX_DURATION_MS, the approval's TTL), so its workflow is lost and nothing else will ever end it. It ends as a
 * run that failed ends (`endRunWithoutReply`): its `run.state_changed` is appended, nothing of the Room's log is
 * changed or removed, and the Runs show the reason. A workflow still alive that tries to move it afterwards finds it
 * ended. It reads every workspace, without anyone acting in one, and logs ids only (ADR-0014). Returns how many it
 * ended.
 */
export async function failAbandonedRuns(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger" | "runLauncher">,
  input: { workingForMs: number },
): Promise<number> {
  const before = new Date(deps.clock.now().getTime() - input.workingForMs);
  let after: RunCursor | undefined;
  let failed = 0;
  for (;;) {
    const page = await dangerouslyFindRunsAcrossWorkspaces(deps.db, {
      statuses: ["working"],
      before,
      startedBefore: before,
      after,
      limit: PAGE_SIZE,
    });
    for (const run of page) {
      after = { createdAt: run.createdAt, id: run.id };
      const fields = {
        runId: toPublicId("run", run.id),
        roomId: toPublicId("room", run.roomId),
        agentId: toPublicId("agent", run.agentId),
        workspaceId: toPublicId("workspace", run.workspaceId),
      };
      try {
        // The run ends in its own workspace, as the person who asked for it; the role given here only completes the
        // type of the lookup, which filters by the workspace alone. One who left keeps the least role.
        const requester = { userId: run.requestedBy, workspaceId: run.workspaceId, role: "member" as const };
        const role = (await findActiveRole(deps.db, requester, run.requestedBy)) ?? "member";
        const ended = await endRunWithoutReply(deps, { ...requester, role }, { runId: run.id, outcome: "timeout" });
        if (!ended.ok || ended.value.resent) continue;
        failed += 1;
        deps.logger.warn("abandoned run failed", fields);
      } catch (error) {
        // The next sweep tries again; the other runs are not held back by this one.
        deps.logger.error("abandoned run could not be failed", { ...fields, ...errorFields(error) });
      }
    }
    if (page.length < PAGE_SIZE) return failed;
  }
}
