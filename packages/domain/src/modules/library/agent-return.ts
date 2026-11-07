import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { ok } from "../../platform/result.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { findActiveRoles } from "../identity/index.ts";
import { canChangeRoomPermissions } from "../policy/index.ts";
import {
  type AgentReturn,
  type AgentReturns,
  announceRoomEvent,
  appendCollectionEvents,
  appendEventIn,
  findLastSeq,
  incrementPermissionsVersion,
  listActiveMemberIds,
  listRoomIdsOfPerson,
  listRoomsOfAgent,
  listSuspendedRoomAgentIds,
  type RoomEvent,
  setRoomAgentSuspended,
} from "../rooms/index.ts";
import { holdGrantsTo } from "./grants.repo.ts";
import {
  findOpenCollectionIds,
  holdCollectionStates,
  listAgentCurrentCollectionIds,
  listAgentsKnowing,
} from "./library.repo.ts";
import { insertAgentRoomCollections, listRoomCollectionIds } from "./room-collections.repo.ts";

type Named = { collectionId: string; name: string };

/**
 * The agent's rows of `adding` in the Room, under its lock, each with a new version of the Room's permissions when the
 * Room did not have it: what `collection.added` says.
 */
export async function bringKnowledge(
  tx: Tx,
  auth: AuthContext,
  input: { roomId: string; agentId: string; adding: readonly Named[]; newToRoom: readonly string[]; now: Date },
) {
  const { roomId, agentId, adding, newToRoom, now } = input;
  await insertAgentRoomCollections(tx, auth, {
    roomId,
    agentId,
    collectionIds: adding.map((collection) => collection.collectionId),
    now,
  });
  const added = [];
  for (const collection of adding) {
    added.push(
      newToRoom.includes(collection.collectionId)
        ? { ...collection, permissionsVersion: await incrementPermissionsVersion(tx, auth, roomId) }
        : collection,
    );
  }
  return added;
}

/** The agent's place back in the Room, with `agent.reinstated`, under the Room's lock. */
export async function reinstateAgent(
  tx: Tx,
  deps: Pick<Deps, "clock">,
  auth: AuthContext,
  input: { roomId: string; agentId: string; name: string; author: RoomEvent["author"]; now: Date },
): Promise<void> {
  const { roomId, agentId, name, author, now } = input;
  await setRoomAgentSuspended(tx, auth, { roomId, agentId, suspendedAt: null });
  // Allowed with what brought it back, under the Room's lock, with an id nobody has yet: nothing refuses it.
  await appendEventIn(
    tx,
    deps,
    auth,
    { roomId, eventId: uuidv7(now), type: "agent.reinstated", author, payload: { agentId, name } },
    { authorize: async () => ok(undefined) },
  );
}

/** The agents suspended in each Room that could come back, an archived one being out of every Room's work. */
async function waitingAgents(tx: Tx, auth: AuthContext, roomIds: readonly string[]) {
  const waiting = [];
  for (const roomId of roomIds) {
    const agentIds = await listSuspendedRoomAgentIds(tx, auth, roomId);
    const summaries = await findAgentSummaries(tx, auth, agentIds);
    for (const agentId of agentIds) {
      const summary = summaries.get(agentId);
      if (!summary || summary.archived) continue;
      // Read under the Room's lock: an edit in progress waits for it before writing there, and reads what is true then.
      const knownIds = await listAgentCurrentCollectionIds(tx, auth, agentId);
      waiting.push({ roomId, agentId, name: summary.name, knownIds });
    }
  }
  return waiting;
}

/** What the agents suspended in these Rooms know, under the Rooms' locks: what a return has to hold, by id. */
export async function knowledgeOfWaitingAgents(
  tx: Tx,
  auth: AuthContext,
  roomIds: readonly string[],
): Promise<string[]> {
  const waiting = await waitingAgents(tx, auth, roomIds);
  return [...new Set(waiting.flatMap((one) => one.knownIds))];
}

/** The Rooms of the person where an agent suspended knows the Collection: a grant may complete them. */
export async function findRoomsWaitingFor(
  tx: Tx,
  auth: AuthContext,
  input: { collectionId: string; userId: string },
): Promise<string[]> {
  const rooms = [];
  for (const roomId of await listRoomIdsOfPerson(tx, auth, input.userId)) {
    const waiting = await waitingAgents(tx, auth, [roomId]);
    if (waiting.some((one) => one.knownIds.includes(input.collectionId))) rooms.push(roomId);
  }
  return rooms;
}

/** ADR-0104: the Rooms where an agent that knows the Collection is suspended, by id: opening it may complete them. */
export async function findRoomsWaitingForCollection(
  tx: Tx,
  auth: AuthContext,
  collectionId: string,
): Promise<string[]> {
  const rooms = new Set<string>();
  for (const { id } of await listAgentsKnowing(tx, auth, collectionId)) {
    for (const room of await listRoomsOfAgent(tx, auth, id)) if (room.suspended) rooms.add(room.id);
  }
  return [...rooms].sort();
}

/** #757 (ADR-0082): see `AgentReturns`, in the module of the Rooms. */
export const agentReturns: AgentReturns = {
  async bringBack(tx, deps, auth, { roomIds, author }) {
    const waiting = await waitingAgents(tx, auth, roomIds);
    // ADR-0026: the Collections, by id, then the grants in one call, by id (ADR-0054). A revoke of what an agent needs
    // holds the Collection first: it ends before this reads the grants, or waits, and then finds the Room requiring it.
    // ADR-0082: like entry, a return ignores knowledge removed while the agent was archived.
    const states = (await holdCollectionStates(tx, auth, [...new Set(waiting.flatMap((one) => one.knownIds))])).filter(
      (state) => state.status === "active",
    );
    const membersOf = new Map<string, string[]>();
    for (const roomId of roomIds) membersOf.set(roomId, await listActiveMemberIds(tx, auth, roomId));
    const everyone = [...new Set([...membersOf.values()].flat())];
    const grants = await holdGrantsTo(
      tx,
      auth,
      states.map((state) => state.id),
      everyone,
    );
    const roles = await findActiveRoles(tx, auth, everyone);
    const openCollectionIds = await findOpenCollectionIds(tx, auth);
    const returns: AgentReturn[] = [];
    for (const [roomId, memberIds] of membersOf) {
      const activeMembers = memberIds.map((userId) => ({
        userId,
        openCollectionIds,
        role: roles.get(userId) ?? null,
        grantedCollectionIds: grants.filter((grant) => grant.userId === userId).map((grant) => grant.collectionId),
      }));
      for (const { agentId, name, knownIds } of waiting.filter((one) => one.roomId === roomId)) {
        const adding = states
          .filter((state) => knownIds.includes(state.id))
          .map((state) => ({ collectionId: state.id, name: state.name }));
        // Read here, not above: an agent that came back just now brought Collections into this Room.
        const inRoom = new Set(await listRoomCollectionIds(tx, auth, roomId));
        const newToRoom = adding
          .map((collection) => collection.collectionId)
          .filter((collectionId) => !inRoom.has(collectionId));
        if (!canChangeRoomPermissions({ addedCollectionIds: newToRoom }, { activeMembers }).allowed) continue;
        const now = deps.clock.now();
        await reinstateAgent(tx, deps, auth, { roomId, agentId, name, author, now });
        const added = await bringKnowledge(tx, auth, { roomId, agentId, adding, newToRoom, now });
        await appendCollectionEvents(tx, deps, auth, "collection.added", { roomId, agentId, author }, added);
        returns.push({ roomId, agentId, seq: await findLastSeq(tx, auth, roomId) });
      }
    }
    return returns;
  },

  async announce(deps, auth, returns) {
    for (const { roomId, agentId, seq } of returns) {
      await announceRoomEvent(deps, { roomId, seq });
      // ADR-0082 (observability): the source of the counter by result; ids only, never a name (ADR-0014).
      deps.logger.info("room agent access changed", {
        roomId: toPublicId("room", roomId),
        agentId: toPublicId("agent", agentId),
        actorId: toPublicId("user", auth.userId),
        seq,
        result: "agent_reinstated",
      });
    }
  },
};
