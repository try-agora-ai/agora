import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok } from "../../platform/result.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { canManageRoomAgents } from "../policy/index.ts";
import { appendCollectionEvents } from "./agent-collection-events.ts";
import type { WithAgentKnowledge } from "./agent-knowledge.ts";
import { appendEvent } from "./append-event.ts";
import type { NamedCollection } from "./entry-access.ts";
import { authorizeInOpenRoom } from "./member-change.ts";
import { requireRoomAccess } from "./require-room-access.ts";
import { logRoomAgentChange, type RoomAgentRefusal, type RoomAgentResult } from "./room-agent-change.ts";
import { announceRoomEvent } from "./room-channel.ts";
import { incrementPermissionsVersion, markRoomAgentRemoved } from "./rooms.repo.ts";

type RemoveRoomAgentError = Extract<
  RoomAgentRefusal,
  { code: "room_not_found" | "not_room_admin" | "room_archived" | "agent_not_in_room" | "event_id_conflict" }
>;

/**
 * An admin takes an agent out of the Room (#17): the link is marked removed, not deleted (ADR-0024), and
 * `agent.removed` records who did it. Under the Room's lock, so a message that mentions the agent is either written
 * before, while it is still in the Room, or refused after. #754 (ADR-0082): the agent takes out the Collections it
 * brought, a `collection.removed` with its id for each, in the same transaction; another agent's, or an admin's link,
 * of the same Collection stays. Each Collection the Room no longer has adds one to the version of its permissions.
 */
export async function removeRoomAgent(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger"> & WithAgentKnowledge,
  auth: AuthContext,
  input: { roomId: string; eventId: string; agentId: string },
): Promise<RoomAgentResult<RemoveRoomAgentError>> {
  const change = { roomId: input.roomId, agentId: input.agentId, type: "agent.removed" as const };
  const access = await requireRoomAccess(deps, auth, input.roomId);
  if (!access.ok) return access;
  const name = (await findAgentSummaries(deps.db, auth, [input.agentId])).get(input.agentId)?.name ?? "";
  const taken: Array<NamedCollection & { permissionsVersion?: number }> = [];
  const seqs: number[] = [];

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
        const now = deps.clock.now();
        const removed = await markRoomAgentRemoved(tx, auth, input.roomId, input.agentId, now);
        if (!removed) return err({ code: "agent_not_in_room" });
        const leaving = await deps.agentKnowledge.takeAway(tx, auth, { ...input, now });
        for (const collection of leaving.collections) {
          // Only a Collection the Room no longer has narrows its permissions (#301).
          const narrows = leaving.leavingCollectionIds.includes(collection.collectionId);
          taken.push(
            narrows
              ? { ...collection, permissionsVersion: await incrementPermissionsVersion(tx, auth, input.roomId) }
              : collection,
          );
        }
        return ok(undefined);
      },
      after: async (tx) => {
        seqs.push(...(await appendCollectionEvents(tx, deps, auth, "collection.removed", input, taken)));
      },
    },
  );
  logRoomAgentChange(deps, auth, change, outcome);
  for (const seq of seqs) await announceRoomEvent(deps, { roomId: input.roomId, seq });
  return outcome;
}
