import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok } from "../../platform/result.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { holdActiveRole } from "../identity/index.ts";
import { canAddAgentToRoom, canManageRoomAgents, missingCollections, type RoomAccessFacts } from "../policy/index.ts";
import { appendCollectionEvents } from "./agent-collection-events.ts";
import type { WithAgentKnowledge } from "./agent-knowledge.ts";
import { appendEvent } from "./append-event.ts";
import type { NamedCollection } from "./entry-access.ts";
import { authorizeInOpenRoom } from "./member-change.ts";
import { requireRoomAccess } from "./require-room-access.ts";
import { logRoomAgentChange, type RoomAgentRefusal, type RoomAgentResult } from "./room-agent-change.ts";
import { announceRoomEvent } from "./room-channel.ts";
import { incrementPermissionsVersion, insertRoomAgent, listRoomAgentIds } from "./rooms.repo.ts";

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
      | "members_without_access"
      | "event_id_conflict";
  }
>;

/**
 * An admin of the Room puts an agent of the workspace's catalog in it (#17): only then can the Room mention it. The
 * link and the `agent.added` event are written in one transaction, under the Room's lock. The agent is read there
 * too: one of another workspace is not found, and one archived is refused. Nothing runs: adding is not mentioning.
 * #754 (ADR-0082): the agent brings the Collections it knows (`canAddAgentToRoom`): a `collection.added` with its id
 * for each, after `agent.added`, in the same transaction; each Collection the Room did not have adds one to the version
 * of its permissions. Locks in the order of ADR-0026: the workspace's row, the Room's, the Collections' by id.
 */
export async function addRoomAgent(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger"> & WithAgentKnowledge,
  auth: AuthContext,
  input: { roomId: string; eventId: string; agentId: string },
): Promise<RoomAgentResult<AddRoomAgentError>> {
  const change = { roomId: input.roomId, agentId: input.agentId, type: "agent.added" as const };
  // A person outside the Room learns nothing about it, not even that it exists.
  const access = await requireRoomAccess(deps, auth, input.roomId);
  if (!access.ok) return access;
  // For the event's name; whether the agent can be added is read again below, under the Room's lock.
  const name = (await findAgentSummaries(deps.db, auth, [input.agentId])).get(input.agentId)?.name ?? "";
  let room: RoomAccessFacts = { membership: null };
  // What the agent brings, decided under the locks, written after `agent.added`.
  const brought: Array<NamedCollection & { permissionsVersion?: number }> = [];
  const seqs: number[] = [];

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
      // ADR-0026: the workspace's row before the Room's, so the roles read below stay as read.
      before: async (tx) => {
        await holdActiveRole(tx, auth, auth.userId);
      },
      // ADR-0030: the permission comes first under the lock, so a resend reaches only an admin of the Room.
      authorize: authorizeInOpenRoom(deps, auth, input.roomId, (facts) => {
        room = facts;
        return canManageRoomAgents(auth, facts);
      }),
      change: async (tx) => {
        const agent = (await findAgentSummaries(tx, auth, [input.agentId])).get(input.agentId);
        if (!agent) return err({ code: "agent_not_found" });
        if (agent.archived) return err({ code: "agent_archived" });
        if ((await listRoomAgentIds(tx, auth, input.roomId)).includes(input.agentId)) {
          return err({ code: "agent_already_in_room" });
        }
        const entering = await deps.agentKnowledge.holdEntering(tx, auth, input);
        const decision = canAddAgentToRoom(auth, room, entering, entering);
        if (!decision.allowed && decision.reason === "members_without_access") {
          const lacking = new Set(
            entering.activeMembers
              .filter((member) => decision.userIds.includes(member.userId))
              .flatMap((member) => missingCollections(member, entering.newCollectionIds)),
          );
          const collections = entering.collections.filter((collection) => lacking.has(collection.collectionId));
          return err({ code: "members_without_access", userIds: decision.userIds, collections });
        }
        const now = deps.clock.now();
        await insertRoomAgent(tx, auth, {
          id: uuidv7(now),
          roomId: input.roomId,
          agentId: input.agentId,
          createdAt: now,
        });
        const collectionIds = entering.collections.map((collection) => collection.collectionId);
        await deps.agentKnowledge.bring(tx, auth, { roomId: input.roomId, agentId: input.agentId, collectionIds, now });
        for (const collection of entering.collections) {
          // Only a Collection the Room did not have widens its permissions (#301).
          const widens = entering.newCollectionIds.includes(collection.collectionId);
          brought.push(
            widens
              ? { ...collection, permissionsVersion: await incrementPermissionsVersion(tx, auth, input.roomId) }
              : collection,
          );
        }
        return ok(undefined);
      },
      after: async (tx) => {
        seqs.push(...(await appendCollectionEvents(tx, deps, auth, "collection.added", input, brought)));
      },
    },
  );
  logRoomAgentChange(deps, auth, change, outcome);
  for (const seq of seqs) await announceRoomEvent(deps, { roomId: input.roomId, seq });
  return outcome;
}
