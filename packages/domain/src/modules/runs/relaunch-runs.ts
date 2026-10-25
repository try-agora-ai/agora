import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import { errorFields } from "../../platform/logger.ts";
import { findActiveRole } from "../identity/index.ts";
import { dangerouslyFindRunsAcrossWorkspaces, type RunCursor } from "./runs.repo.ts";

/** Queued runs are read this many at a time, the oldest first. */
const PAGE_SIZE = 100;

/**
 * Launches again each run still queued `queuedForMs` after it was asked for whose workflow does not exist (ADR-0034:
 * the run's row is the outbox of its launch). The launch right after the message is the fast path; this sweep is the
 * one that does not lose a run when that launch failed after the message was announced. Launching twice runs nothing
 * twice (the run's workflow id and REJECT_DUPLICATE), so two sweeps racing, or a sweep racing the fast path, are safe.
 * It reads every workspace, without anyone acting in one, and logs ids only (ADR-0014). Returns how many it launched.
 */
export async function relaunchQueuedRuns(
  deps: Pick<Deps, "db" | "clock" | "logger" | "runLauncher">,
  input: { queuedForMs: number },
): Promise<number> {
  const before = new Date(deps.clock.now().getTime() - input.queuedForMs);
  let after: RunCursor | undefined;
  let launched = 0;
  for (;;) {
    const page = await dangerouslyFindRunsAcrossWorkspaces(deps.db, {
      statuses: ["queued"],
      before,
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
        if (await deps.runLauncher.isLaunched({ runId: run.id, roomId: run.roomId })) continue;
        // The run acts for the person who asked for it, with the role they have now (ADR-0009). The role given here
        // only completes the type: the lookup filters by the workspace alone.
        const requester = { userId: run.requestedBy, workspaceId: run.workspaceId, role: "member" as const };
        const role = await findActiveRole(deps.db, requester, run.requestedBy);
        if (!role) {
          // They left the workspace: nobody can act for them there. The run stays queued, and the alert reports it.
          deps.logger.info("run not launched again: its requester left the workspace", fields);
          continue;
        }
        await deps.runLauncher.launch({
          runId: run.id,
          roomId: run.roomId,
          agentId: run.agentId,
          workspaceId: run.workspaceId,
          requestedBy: run.requestedBy,
          role,
          // #233: a run launched again by "Try again" keeps, in its spans and logs, the run it repeats.
          ...(run.retryOf !== null && { retryOf: run.retryOf }),
        });
        launched += 1;
        deps.logger.info("run launched again", fields);
      } catch (error) {
        // Temporal out of reach for this run: the next sweep tries again; the others are not held back by it.
        deps.logger.error("run launch failed", { ...fields, ...errorFields(error) });
      }
    }
    if (page.length < PAGE_SIZE) return launched;
  }
}
