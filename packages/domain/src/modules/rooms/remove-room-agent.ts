import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok } from "../../platform/result.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { canManageRoomAgents } from "../policy/index.ts";
import { appendEvent } from "./append-event.ts";
import { authorizeInOpenRoom } from "./member-change.ts";
import { requireRoomAccess } from "./require-room-access.ts";
import { logRoomAgentChange, type RoomAgentRefusal, type RoomAgentResult } from "./room-agent-change.ts";
import { markRoomAgentRemoved } from "./rooms.repo.ts";

type RemoveRoomAgentError = Extract<
  RoomAgentRefusal,
  { code: "room_not_found" | "not_room_admin" | "room_archived" | "agent_not_in_room" | "event_id_conflict" }
>;

/**
 * An admin takes an agent out of the Room (#17): the link is marked removed, not deleted (ADR-0024), and
 * `agent.removed` records who did it. Under the Room's lock, so a message that mentions the agent is either written
 * before, while it is still in the Room, or refused after.
 */
export async function removeRoomAgent(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { roomId: string; eventId: string; agentId: string },
): Promise<RoomAgentResult<RemoveRoomAgentError>> {
  const change = { roomId: input.roomId, agentId: input.agentId, type: "agent.removed" as const };
  const access = await requireRoomAccess(deps, auth, input.roomId);
  if (!access.ok) return access;
  const name = (await findAgentSummaries(deps.db, auth, [input.agentId])).get(input.agentId)?.name ?? "";

  const outcome = await appendEvent<RemoveRoomAgentError>(
    deps,
    auth,
    {
      roomId: input.roomId,
      eventId: input.eventId,
      type: "agent.removed",
      author: { type: "user", id: auth.userId },
      payload: { agentId: input.agentId, name },
    },
    {
      // ADR-0030: the permission comes first under the lock, so a resend reaches only an admin of the Room.
      // #711: an archived Room keeps its agents until it is restored.
      authorize: authorizeInOpenRoom(deps, auth, input.roomId, (facts) => canManageRoomAgents(auth, facts)),
      change: async (tx) => {
        const removed = await markRoomAgentRemoved(tx, auth, input.roomId, input.agentId, deps.clock.now());
        return removed ? ok(undefined) : err({ code: "agent_not_in_room" });
      },
    },
  );
  logRoomAgentChange(deps, auth, change, outcome);
  return outcome;
}
