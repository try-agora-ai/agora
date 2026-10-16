import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { appendEvent, startAgentWriting, stopAgentWriting } from "../rooms/index.ts";
import { stateEventId } from "./run-event-id.ts";
import { findRun, type RunOutcome, transitionRun } from "./runs.repo.ts";

type ChangeRunStateError = { code: "run_not_found" } | { code: "run_not_in_state" };

/**
 * The run starts working or is done (#18, item 4): the row and `run.state_changed` change in one transaction, under
 * the Room's lock. Repeating a change that already happened (a retried activity) returns ok and writes nothing; a
 * change out of order (done before working) is refused. `outcome` says how a done run ended (#19); a run whose reply
 * was posted is moved by `postRunReply`, with its message, before it comes here.
 */
export async function changeRunState(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input:
    | { runId: string; status: "working" }
    | { runId: string; status: "done"; outcome: Exclude<RunOutcome, "posted"> },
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
        const at = deps.clock.now();
        const moved = await transitionRun(
          tx,
          auth,
          input.status === "working"
            ? { runId: found.id, from: "queued", to: "working", at }
            : { runId: found.id, from: "working", to: "done", at, outcome: input.outcome },
        );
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
      ...(input.status === "done" && { outcome: input.outcome }),
    });
  }
  // #19, item 2: after the commit, and again on a repeated change, so a retried step puts back a signal it lost.
  const writing = { roomId: found.roomId, agentId: found.agentId, runId: found.id };
  if (input.status === "working") await startAgentWriting(deps, writing);
  else await stopAgentWriting(deps, writing);
  return ok(undefined);
}
