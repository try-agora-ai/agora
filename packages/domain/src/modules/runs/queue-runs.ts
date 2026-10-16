import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok } from "../../platform/result.ts";
import { findAgentRecord } from "../agents/index.ts";
import { canPostMessage } from "../policy/index.ts";
import { appendEvent, type RoomNotFound, type RunStatus, requireRoomAccess } from "../rooms/index.ts";
import { queuedEventId } from "./run-event-id.ts";
import { findRun, insertQueuedRun } from "./runs.repo.ts";

export type QueuedRun = { runId: string; agentId: string; created: boolean; status: RunStatus };

/**
 * Asks each agent for a run answering the message at `triggerSeq` (#18, item 1): the run row, queued, with the
 * agent's version of now, and `run.state_changed` queued in the Room's log, in one transaction under the Room's
 * lock. The same message and agent again returns the run already there (`created: false`), also when two calls
 * race. An agent that is not in the workspace gets no run.
 */
export async function queueRuns(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { roomId: string; triggerSeq: number; agentIds: string[] },
): Promise<QueuedRun[]> {
  const queued: QueuedRun[] = [];
  for (const agentId of input.agentIds) {
    const now = deps.clock.now();
    const runId = uuidv7(now);
    const outcome = await appendEvent<{ code: "agent_not_found" } | RoomNotFound>(
      deps,
      auth,
      {
        roomId: input.roomId,
        eventId: queuedEventId(input.roomId, input.triggerSeq, agentId),
        type: "run.state_changed",
        author: { type: "system" },
        payload: { runId, agentId, status: "queued", triggerSeq: input.triggerSeq },
      },
      {
        // Asked by a message of the person, who may still write in the Room when the run is written (ADR-0030).
        authorize: (tx) => requireRoomAccess({ db: tx, logger: deps.logger }, auth, input.roomId, canPostMessage),
        change: async (tx) => {
          const agent = await findAgentRecord(tx, auth, agentId);
          if (!agent) return err({ code: "agent_not_found" });
          const inserted = await insertQueuedRun(tx, auth, {
            id: runId,
            roomId: input.roomId,
            agentId,
            agentVersionId: agent.current.id,
            triggerSeq: input.triggerSeq,
            createdAt: now,
          });
          // The run and its queued event are written together, so a run without the event cannot exist.
          if (!inserted) throw new Error("A run exists for this message and agent without its queued event");
          return ok(undefined);
        },
      },
    );
    // The event id comes from the run's own key (message and agent): another event cannot hold it.
    if (!outcome.ok && outcome.error.code === "event_id_conflict") throw new Error("A run's queued event id is taken");
    if (!outcome.ok) continue;
    const { event, resent } = outcome.value;
    if (event.type !== "run.state_changed") throw new Error("The queued event of a run has another type");
    // A run asked for before may have moved on since; its state is read back for the caller.
    const status = resent ? ((await findRun(deps.db, auth, event.payload.runId))?.status ?? "queued") : "queued";
    queued.push({ runId: event.payload.runId, agentId, created: !resent, status });
    // ADR-0014: ids and state only. The source of the counter of runs created.
    if (!resent) {
      deps.logger.info("run created", {
        runId: toPublicId("run", event.payload.runId),
        roomId: toPublicId("room", input.roomId),
        agentId: toPublicId("agent", agentId),
        status: "queued",
      });
    }
  }
  return queued;
}
