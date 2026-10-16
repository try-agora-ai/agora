import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import { dangerouslyFindUnfinishedRunsAcrossWorkspaces } from "./runs.repo.ts";

/** At most this many stuck runs are reported at a time; the oldest first. */
const REPORT_LIMIT = 100;

/**
 * Logs a warning for each run still queued or working `stuckAfterMs` after it was asked for (#18, observability): the
 * source of the alert. It reads every workspace, without anyone acting in one, and logs ids and state only
 * (ADR-0014). Returns how many it reported.
 */
export async function reportStuckRuns(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  input: { stuckAfterMs: number },
): Promise<number> {
  const now = deps.clock.now();
  const stuck = await dangerouslyFindUnfinishedRunsAcrossWorkspaces(
    deps.db,
    new Date(now.getTime() - input.stuckAfterMs),
    REPORT_LIMIT,
  );
  for (const run of stuck) {
    deps.logger.warn("run stuck", {
      runId: toPublicId("run", run.id),
      roomId: toPublicId("room", run.roomId),
      agentId: toPublicId("agent", run.agentId),
      workspaceId: toPublicId("workspace", run.workspaceId),
      status: run.status,
      ageMs: now.getTime() - run.createdAt.getTime(),
    });
  }
  return stuck.length;
}
