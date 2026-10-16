import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { errorFields } from "../../platform/logger.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { listRoomAgentIds, postMessage, type RoomEvent } from "../rooms/index.ts";
import { queueRuns } from "./queue-runs.ts";
import { selectAgentsToRun } from "./select-agents.ts";

type PostMessageDeps = Pick<Deps, "db" | "redis" | "clock" | "logger" | "runLauncher">;

/**
 * What the Room Orchestrator does after a message is stored (#18, items 1 and 2): the agents of the Room it mentions,
 * each asked for a run, queued, and each run launched. A run still queued is launched again when the same message is
 * processed again (a resend after a lost answer), and by the worker's sweep when its launch was lost (ADR-0034); one
 * that already started or ended is not, so the agent never runs twice for one message.
 */
async function requestRuns(deps: PostMessageDeps, auth: AuthContext, roomId: string, event: RoomEvent): Promise<void> {
  if (event.type !== "message.posted") return;
  const mentions = event.payload.mentions ?? [];
  // Most messages call no agent: they cost no read.
  if (!mentions.some((mention) => mention.type === "agent")) return;
  const inRoom = await listRoomAgentIds(deps.db, auth, roomId);
  const agents = await findAgentSummaries(deps.db, auth, inRoom);
  const agentIds = selectAgentsToRun({
    authorType: event.author.type,
    mentions,
    // An agent archived in the catalog stays in the Room but answers no one (#16).
    agentsInRoom: inRoom.filter((agentId) => agents.get(agentId)?.archived === false),
  });
  if (agentIds.length === 0) return;
  const runs = await queueRuns(deps, auth, { roomId, triggerSeq: event.seq, agentIds });
  for (const run of runs) {
    if (run.status !== "queued") continue;
    // ADR-0034: the fast path. A launch that fails leaves the run's row queued, and the worker's sweep
    // (`relaunchQueuedRuns`) launches it again; the message is stored, so the request still succeeds (orchestrator's
    // decision on #19). The client's resend launches it too.
    try {
      await deps.runLauncher.launch({
        runId: run.runId,
        roomId,
        agentId: run.agentId,
        workspaceId: auth.workspaceId,
        requestedBy: auth.userId,
        role: auth.role,
      });
    } catch (error) {
      deps.logger.warn("run launch failed", {
        runId: toPublicId("run", run.runId),
        roomId: toPublicId("room", roomId),
        ...errorFields(error),
      });
    }
  }
}

/** A person posts a message (`postMessage`), and the agents it mentions in the Room are asked for their runs. */
export async function postMessageAndRequestRuns(
  deps: PostMessageDeps,
  auth: AuthContext,
  input: Parameters<typeof postMessage>[2],
): ReturnType<typeof postMessage> {
  const posted = await postMessage(deps, auth, input);
  if (posted.ok) await requestRuns(deps, auth, input.roomId, posted.value.event);
  return posted;
}
