import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { errorFields } from "../../platform/logger.ts";
import { releaseRunIn } from "../billing/index.ts";
import { type ArchiveCancelled, appendEventIn, archiveRoom } from "../rooms/index.ts";
import { findRunApprovals } from "./approvals.repo.ts";
import { findOpenRuns, markRunStopped, transitionRun } from "./runs.repo.ts";
import { removedEvent } from "./stop-run.ts";

/**
 * #440 (decision 4 of epic #437; the working run, the orchestrator's decision on #440 for the founder to confirm): the
 * Room is archived (`archiveRoom`) and, in the same transaction under its lock, every run of it not finished is
 * stopped as by "Stop" (#387), by who archived: a queued one is removed from the queue and never works; one working or
 * waiting for an approval is told to stop, and ends with nothing posted, its pending approval cancelled and an approved
 * action not begun never begun (`endStoppedRun`). The archive's line says how many runs and approvals it cancelled.
 * Restoring reopens none of them. Here, not in `rooms`, because the runs are this module's, and it reads `rooms`.
 */
export async function archiveRoomStoppingRuns(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger" | "runLauncher">,
  auth: AuthContext,
  input: { roomId: string; eventId: string },
) {
  const told: string[] = [];
  // What this archive cancelled, known only when it is the first time: a resend runs none of it again.
  let cancelled: ArchiveCancelled | undefined;
  const archived = await archiveRoom(deps, auth, input, async (tx, now) => {
    let runs = 0;
    let approvals = 0;
    for (const run of await findOpenRuns(tx, auth, input.roomId)) {
      if (run.status === "queued") {
        // Read under the Room's lock in this transaction: nothing else moves it, and its event id is its own.
        await transitionRun(tx, auth, {
          runId: run.id,
          from: "queued",
          to: "cancelled",
          at: now,
          outcome: "removed_from_queue",
          stoppedBy: auth.userId,
        });
        // ADR-0151: a queued run never starts now, so it gives its reservation of credits back here.
        await releaseRunIn(tx, deps, auth, { runId: run.id });
        await appendEventIn(tx, deps, auth, removedEvent(run, auth), {
          // The system records a change already made, under this same lock (ADR-0030).
          authorize: async () => ({ ok: true, value: undefined }),
        });
        runs += 1;
      } else if (await markRunStopped(tx, auth, { runId: run.id, stoppedBy: auth.userId })) {
        // Stopped already by a person, it is theirs: the archive neither counts nor tells it, nor its approval.
        told.push(run.id);
        runs += 1;
        // Its pending approval is cancelled when the run ends stopped (`endStoppedRun`), after it is told.
        const pending = await findRunApprovals(tx, auth, run.id);
        approvals += pending.filter((approval) => approval.status === "pending").length;
      }
    }
    cancelled = { runs, approvals };
    return cancelled;
  });
  if (!archived.ok) return archived;
  if (archived.value.resent) {
    // ADR-0071 (Idempotence): a resend tells again, as one of "Stop" does, each run this archive stopped that has not
    // ended yet; the first telling may not have reached it. A resend is by who archived (`appendEvent`), and after the
    // archive no run of the Room is queued.
    for (const run of await findOpenRuns(deps.db, auth, input.roomId)) {
      if (run.stoppedBy === auth.userId) told.push(run.id);
    }
  }
  for (const runId of told) {
    try {
      await deps.runLauncher.tellStop({ runId });
    } catch (error) {
      // Who stopped it is stored: the run's post and its request for an approval read it, as after a "Stop" (#387).
      deps.logger.warn("run stop not told to the run", { runId: toPublicId("run", runId), ...errorFields(error) });
    }
  }
  if (cancelled) {
    // ADR-0014: ids and counts only.
    deps.logger.info("room archive cancelled runs", {
      roomId: toPublicId("room", input.roomId),
      actorId: toPublicId("user", auth.userId),
      ...cancelled,
    });
  }
  return archived;
}
