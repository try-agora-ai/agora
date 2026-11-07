import { findActiveRoles } from "../identity/index.ts";
import { type AgentKnowledge, listActiveMemberIds } from "../rooms/index.ts";
import { holdGrantsTo } from "./grants.repo.ts";
import { findOpenCollectionIds, holdCollectionStates, listAgentCurrentCollectionIds } from "./library.repo.ts";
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
    const openCollectionIds = await findOpenCollectionIds(tx, auth);
    // ADR-0054: in one call, by grant id, after the Collections' rows. #945: every Collection of the agent, not only the
    // new ones, for whether the person adding it sees it; what members lack is still counted on the new ones.
    const grants = await holdGrantsTo(
      tx,
      auth,
      collections.map((collection) => collection.collectionId),
      userIds,
    );
    const activeMembers = userIds.map((userId) => ({
      userId,
      openCollectionIds,
      role: roles.get(userId) ?? null,
      grantedCollectionIds: grants.filter((grant) => grant.userId === userId).map((grant) => grant.collectionId),
    }));
    return { collections, newCollectionIds, activeMembers };
  },
  bring: insertAgentRoomCollections,
  async takeAway(tx, auth, input) {
    const taken = await markAgentRoomCollectionsRemoved(tx, auth, input);
    const kept = new Set(await listRoomCollectionIds(tx, auth, input.roomId));
    // By id, as an entry holds them (ADR-0026), for their names now.
    const collections = (await holdCollectionStates(tx, auth, taken)).map((state) => ({
      collectionId: state.id,
      name: state.name,
    }));
    return {
      collections,
      leavingCollectionIds: taken.filter((collectionId) => !kept.has(collectionId)),
    };
  },
};
