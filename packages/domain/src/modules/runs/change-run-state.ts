import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { appendEvent } from "../rooms/index.ts";
import { stateEventId } from "./run-event-id.ts";
import { findRun, transitionRun } from "./runs.repo.ts";

type ChangeRunStateError = { code: "run_not_found" } | { code: "run_not_in_state" };

const PREVIOUS = { working: "queued", done: "working" } as const;

/**
 * The run starts working or is done (#18, item 4): the row and `run.state_changed` change in one transaction, under
 * the Room's lock. Repeating a change that already happened (a retried activity) returns ok and writes nothing; a
 * change out of order (done before working) is refused.
 */
export async function changeRunState(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { runId: string; status: "working" | "done" },
): Promise<Result<void, ChangeRunStateError>> {
  const found = await findRun(deps.db, auth, input.runId);
  if (!found) return err({ code: "run_not_found" });
  const outcome = await appendEvent<ChangeRunStateError>(
    deps,
    auth,
    {
      roomId: found.roomId,
      eventId: stateEventId(found.id, input.status),
      type: "run.state_changed",
      author: { type: "system" },
      payload: { runId: found.id, agentId: found.agentId, status: input.status, triggerSeq: found.triggerSeq },
    },
    {
      // The system moves a run it already accepted, whoever is in the Room now (ADR-0030). Whether the reply still
      // enters the Room is decided when it is posted (#19).
      authorize: async () => ok(undefined),
      change: async (tx) => {
        const moved = await transitionRun(tx, auth, {
          runId: found.id,
          from: PREVIOUS[input.status],
          to: input.status,
          at: deps.clock.now(),
        });
        return moved ? ok(undefined) : err({ code: "run_not_in_state" });
      },
    },
  );
  if (!outcome.ok) {
    // The Room is never deleted (ADR-0024) and the run points at it, and the event id is the run's own: either
    // refusal is a broken invariant.
    if (outcome.error.code === "room_not_found" || outcome.error.code === "event_id_conflict") {
      throw new Error(`A run's state could not be written: ${outcome.error.code}`);
    }
    return err(outcome.error);
  }
  // ADR-0014: ids and state only. `done` is the source of the counter of runs finished.
  if (!outcome.value.resent) {
    deps.logger.info("run state changed", {
      runId: toPublicId("run", found.id),
      roomId: toPublicId("room", found.roomId),
      agentId: toPublicId("agent", found.agentId),
      status: input.status,
    });
  }
  return ok(undefined);
}
