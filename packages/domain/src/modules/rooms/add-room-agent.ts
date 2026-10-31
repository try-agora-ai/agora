import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok } from "../../platform/result.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { canManageRoomAgents } from "../policy/index.ts";
import { appendEvent } from "./append-event.ts";
import { authorizeInOpenRoom } from "./member-change.ts";
import { requireRoomAccess } from "./require-room-access.ts";
import { logRoomAgentChange, type RoomAgentRefusal, type RoomAgentResult } from "./room-agent-change.ts";
import { insertRoomAgent, listRoomAgentIds } from "./rooms.repo.ts";

type AddRoomAgentError = Extract<
  RoomAgentRefusal,
  {
    code:
      | "room_not_found"
      | "not_room_admin"
      | "agent_not_found"
      | "agent_archived"
      | "agent_already_in_room"
      | "room_archived"
      | "event_id_conflict";
  }
>;

/**
 * An admin of the Room puts an agent of the workspace's catalog in it (#17): only then can the Room mention it. The
 * link and the `agent.added` event are written in one transaction, under the Room's lock. The agent is read there
 * too: one of another workspace is not found, and one archived is refused. Nothing runs: adding is not mentioning.
 */
export async function addRoomAgent(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { roomId: string; eventId: string; agentId: string },
): Promise<RoomAgentResult<AddRoomAgentError>> {
  const change = { roomId: input.roomId, agentId: input.agentId, type: "agent.added" as const };
  // A person outside the Room learns nothing about it, not even that it exists.
  const access = await requireRoomAccess(deps, auth, input.roomId);
  if (!access.ok) return access;
  // For the event's name; whether the agent can be added is read again below, under the Room's lock.
  const name = (await findAgentSummaries(deps.db, auth, [input.agentId])).get(input.agentId)?.name ?? "";

  const outcome = await appendEvent<AddRoomAgentError>(
    deps,
    auth,
    {
      roomId: input.roomId,
      eventId: input.eventId,
      type: "agent.added",
      author: { type: "user", id: auth.userId },
      payload: { agentId: input.agentId, name },
    },
    {
      // ADR-0030: the permission comes first under the lock, so a resend reaches only an admin of the Room.
      authorize: authorizeInOpenRoom(deps, auth, input.roomId, (facts) => canManageRoomAgents(auth, facts)),
      change: async (tx) => {
        const agent = (await findAgentSummaries(tx, auth, [input.agentId])).get(input.agentId);
        if (!agent) return err({ code: "agent_not_found" });
        if (agent.archived) return err({ code: "agent_archived" });
        if ((await listRoomAgentIds(tx, auth, input.roomId)).includes(input.agentId)) {
          return err({ code: "agent_already_in_room" });
        }
        const now = deps.clock.now();
        await insertRoomAgent(tx, auth, {
          id: uuidv7(now),
          roomId: input.roomId,
          agentId: input.agentId,
          createdAt: now,
        });
        return ok(undefined);
      },
    },
  );
  logRoomAgentChange(deps, auth, change, outcome);
  return outcome;
}
