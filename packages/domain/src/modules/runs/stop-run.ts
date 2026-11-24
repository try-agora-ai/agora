import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { errorFields } from "../../platform/logger.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { releaseRunIn } from "../billing/index.ts";
import { canStopRun } from "../policy/index.ts";
import {
  announceRoomEvent,
  appendEventIn,
  findRunStopEntry,
  insertRunStopEntry,
  lockRoom,
  type RoomNotFound,
  requireRoomAccess,
} from "../rooms/index.ts";
import { stateEventId } from "./run-event-id.ts";
import { findRun, markRunStopped, type RunRecord, transitionRun } from "./runs.repo.ts";

type StopRunError =
  | RoomNotFound
  | { code: "run_not_found" }
  | { code: "cannot_stop_run" }
  | { code: "run_not_stoppable" }
  | { code: "event_id_conflict" };

/** The state the run was in when this request stopped it; none when it had been stopped already. */
type StoppedFrom = "queued" | "working" | "awaiting_approval";

type Stopped = { outcome: "stopped" | "removed_from_queue"; stoppedFrom?: StoppedFrom };

/**
 * #387 (P10, E8 and E12 of epic #4): an active member of the Room stops a run of it (`canStopRun`), whoever asked for
 * it. Under the Room's lock, with the run's state read there:
 *
 * - queued, it never starts: `queued → cancelled` with `removed_from_queue` and who removed it, its
 *   `run.state_changed` and the entry `run.stopped` of the log of audit commit together. The Room's schedule still
 *   starts its workflow when its turn comes, which finds it removed and ends at once (`startRunWorking`).
 * - working, or waiting for an approval, who stopped it is written on the run with the entry; after the commit the run
 *   is told, and ends `cancelled` with `stopped` and nothing posted (`endStoppedRun`), once an action it executes ends.
 *   The post and the request for an approval read who stopped it under the same lock, so a run that misses the signal
 *   posts nothing either.
 *
 * A run stopped already answers `stopped` and records nothing; a finished one is `run_not_stoppable`. The `eventId` is
 * kept with the entry: its resend answers as the request did, even once the run ended, and tells the run again. Who
 * does not read the Room gets `room_not_found`, as for a run that does not exist; an Owner who only reads it,
 * `cannot_stop_run`.
 */
export async function stopRun(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger" | "runLauncher">,
  auth: AuthContext,
  input: { roomId: string; runId: string; eventId: string },
): Promise<Result<Stopped, StopRunError>> {
  const found = await findRun(deps.db, auth, input.runId);
  if (!found || found.roomId !== input.roomId) {
    // A run of another Room reads the same as one that does not exist, once the Room itself may be read.
    const access = await requireRoomAccess(deps, auth, input.roomId);
    return access.ok ? err({ code: "run_not_found" }) : access;
  }
  const outcome = await deps.db.transaction(async (tx): Promise<Result<Stopped & { seq?: number }, StopRunError>> => {
    if (!(await lockRoom(tx, auth, input.roomId))) return err({ code: "room_not_found" });
    // ADR-0030: the permission comes first under the lock, with the place the person has in the Room now.
    const access = await requireRoomAccess({ db: tx, logger: deps.logger }, auth, input.roomId);
    if (!access.ok) return access;
    if (!canStopRun({ type: "user", userId: auth.userId }, access.value)) return err({ code: "cannot_stop_run" });
    const run = await findRun(tx, auth, found.id);
    if (!run) throw new Error("A run was not found under its Room's lock");
    const earlier = await findRunStopEntry(tx, auth, input.eventId);
    if (earlier) {
      // Someone else's stop, or one of another run, is not this request's to read (#162).
      if (earlier.runId !== run.id || earlier.actorId !== auth.userId) return err({ code: "event_id_conflict" });
      return ok({ outcome: run.outcome === "removed_from_queue" ? "removed_from_queue" : "stopped" });
    }
    const now = deps.clock.now();
    const entry = { id: uuidv7(now), roomId: run.roomId, runId: run.id, eventId: input.eventId, createdAt: now };
    switch (run.status) {
      case "queued": {
        const removed = await transitionRun(tx, auth, {
          runId: run.id,
          from: "queued",
          to: "cancelled",
          at: now,
          outcome: "removed_from_queue",
          stoppedBy: auth.userId,
        });
        if (!removed) throw new Error("A queued run under its Room's lock could not be removed");
        // ADR-0151: it never starts, so its end in the run worker never comes to give its credits back.
        await releaseRunIn(tx, deps, auth, { runId: run.id });
        const written = await appendEventIn(tx, deps, auth, removedEvent(run, auth), {
          // The system records a change already made, under this same lock (ADR-0030).
          authorize: async () => ok(undefined),
        });
        if (!written.ok) throw new Error(`A removed run's state could not be written: ${written.error.code}`);
        await insertRunStopEntry(tx, auth, entry);
        return ok({ outcome: "removed_from_queue", stoppedFrom: "queued", seq: written.value.event.seq });
      }
      case "working":
      case "awaiting_approval": {
        if (!(await markRunStopped(tx, auth, { runId: run.id, stoppedBy: auth.userId }))) {
          return ok({ outcome: "stopped" });
        }
        await insertRunStopEntry(tx, auth, entry);
        return ok({ outcome: "stopped", stoppedFrom: run.status });
      }
      case "done":
      case "limit_reached":
      case "failed":
      case "cancelled":
        return err({ code: "run_not_stoppable" });
      default:
        throw new Error(`A run state this code does not know: ${JSON.stringify(run.status satisfies never)}`);
    }
  });
  if (!outcome.ok) return outcome;
  const { seq, ...stopped } = outcome.value;
  const ids = {
    runId: toPublicId("run", found.id),
    roomId: toPublicId("room", found.roomId),
    agentId: toPublicId("agent", found.agentId),
  };
  if (seq !== undefined) await announceRoomEvent(deps, { roomId: found.roomId, seq });
  if (stopped.stoppedFrom !== undefined) {
    // ADR-0014: ids and states only. The source of `agora.run.stop.count`.
    deps.logger.info("run stopped", {
      ...ids,
      userId: toPublicId("user", auth.userId),
      stoppedFrom: stopped.stoppedFrom,
    });
  }
  if (stopped.outcome === "stopped") {
    try {
      await deps.runLauncher.tellStop({ runId: found.id });
    } catch (error) {
      // Who stopped it is stored: the run's post and its request for an approval read it, and a resend tells it again.
      deps.logger.warn("run stop not told to the run", { ...ids, ...errorFields(error) });
    }
  }
  return ok(stopped);
}

/**
 * The `run.state_changed` of a run removed from the queue, by the system, once per run whoever repeats it. #440: also
 * of one an archive of the Room removed, by who archived it.
 */
export function removedEvent(run: RunRecord, auth: AuthContext) {
  return {
    roomId: run.roomId,
    eventId: stateEventId(run.id, "cancelled"),
    type: "run.state_changed" as const,
    author: { type: "system" as const },
    payload: {
      runId: run.id,
      agentId: run.agentId,
      triggerSeq: run.triggerSeq,
      status: "cancelled" as const,
      reason: "removed_from_queue" as const,
      requestedBy: run.requestedBy,
      stoppedBy: auth.userId,
    },
  };
}
