import { findActiveRoles } from "../identity/index.ts";
import { type AgentKnowledge, listActiveMemberIds } from "../rooms/index.ts";
import { holdGrantHolders } from "./grants.repo.ts";
import { findCollectionNames, holdCollectionStates, listAgentCurrentCollectionIds } from "./library.repo.ts";
import {
  insertAgentRoomCollections,
  listRoomCollectionIds,
  markAgentRoomCollectionsRemoved,
} from "./room-collections.repo.ts";

/** #754 (ADR-0082): the Collections an agent brings into a Room and takes out, as the rooms module takes them. */
export const agentKnowledge: AgentKnowledge = {
  async holdEntering(tx, auth, input) {
    const known = await listAgentCurrentCollectionIds(tx, auth, input.agentId);
    // A Collection removed since the agent was saved is no longer anyone's to bring.
    const collections = (await holdCollectionStates(tx, auth, known))
      .filter((state) => state.status === "active")
      .map((state) => ({ collectionId: state.id, name: state.name }));
    const inRoom = new Set(await listRoomCollectionIds(tx, auth, input.roomId));
    const newCollectionIds = collections
      .map((collection) => collection.collectionId)
      .filter((collectionId) => !inRoom.has(collectionId));
    const userIds = await listActiveMemberIds(tx, auth, input.roomId);
    const roles = await findActiveRoles(tx, auth, userIds);
    const granted = new Map<string, string[]>(userIds.map((userId) => [userId, []]));
    // In the order of the Collections' ids, as their rows were held.
    for (const collectionId of newCollectionIds) {
      for (const holder of await holdGrantHolders(tx, auth, collectionId, userIds)) {
        granted.get(holder)?.push(collectionId);
      }
    }
    const activeMembers = userIds.map((userId) => ({
      userId,
      role: roles.get(userId) ?? null,
      grantedCollectionIds: granted.get(userId) ?? [],
    }));
    return { collections, newCollectionIds, activeMembers };
  },
  bring: insertAgentRoomCollections,
  async takeAway(tx, auth, input) {
    const taken = await markAgentRoomCollectionsRemoved(tx, auth, input);
    const kept = new Set(await listRoomCollectionIds(tx, auth, input.roomId));
    const names = await findCollectionNames(tx, auth, taken);
    return {
      collections: taken.map((collectionId) => ({ collectionId, name: names.get(collectionId) ?? "" })),
      leavingCollectionIds: taken.filter((collectionId) => !kept.has(collectionId)),
    };
  },
};
