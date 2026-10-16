import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import { dangerouslyFindRunsAcrossWorkspaces, type RunCursor } from "./runs.repo.ts";

/** Stuck runs are read this many at a time, the oldest first. */
const PAGE_SIZE = 100;

/**
 * Logs a warning for each run still queued or working `stuckAfterMs` after it was asked for (#18, observability): the
 * source of the alert. It reads every workspace, without anyone acting in one, and logs ids and state only
 * (ADR-0014). A run becomes stuck in the order it was asked for, so a sweep goes on from where the one before it
 * stopped (`after`), page by page until none is left: each stuck run is reported once, however many there are.
 * Returns how many it reported and where the next sweep goes on from.
 */
export async function reportStuckRuns(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  input: { stuckAfterMs: number; after?: RunCursor | undefined },
): Promise<{ reported: number; after: RunCursor | undefined }> {
  const now = deps.clock.now();
  const before = new Date(now.getTime() - input.stuckAfterMs);
  let after = input.after;
  let reported = 0;
  for (;;) {
    const page = await dangerouslyFindRunsAcrossWorkspaces(deps.db, {
      statuses: ["queued", "working"],
      before,
      after,
      limit: PAGE_SIZE,
    });
    for (const run of page) {
      deps.logger.warn("run stuck", {
        runId: toPublicId("run", run.id),
        roomId: toPublicId("room", run.roomId),
        agentId: toPublicId("agent", run.agentId),
        workspaceId: toPublicId("workspace", run.workspaceId),
        status: run.status,
        ageMs: now.getTime() - run.createdAt.getTime(),
      });
      after = { createdAt: run.createdAt, id: run.id };
    }
    reported += page.length;
    if (page.length < PAGE_SIZE) return { reported, after };
  }
}
