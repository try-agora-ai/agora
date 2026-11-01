import { uuidv7 } from "../../platform/ids.ts";
import { ok } from "../../platform/result.ts";
import type { AgentRooms, RoomNotice } from "../agents/index.ts";
import { findActiveRoles } from "../identity/index.ts";
import { canChangeRoomPermissions, missingCollections } from "../policy/index.ts";
import {
  announceRoomEvent,
  appendCollectionEvents,
  appendEventIn,
  findLastSeq,
  findRoomAgentStatus,
  incrementPermissionsVersion,
  listActiveMemberIds,
  lockRoomsOfAgent,
  setRoomAgentSuspended,
} from "../rooms/index.ts";
import { holdGrantsTo } from "./grants.repo.ts";
import { holdCollectionStates } from "./library.repo.ts";
import {
  insertAgentRoomCollections,
  listAgentRoomCollectionIds,
  listRoomCollectionIds,
  markAgentRoomCollectionsLeft,
} from "./room-collections.repo.ts";

type Named = { collectionId: string; name: string };

/** #757 (ADR-0082): what a change of an agent's knowledge writes in its Rooms, as the agents' use cases take it. */
export const agentRooms: AgentRooms = {
  holdRooms: lockRoomsOfAgent,

  async applyKnowledge(tx, deps, auth, input) {
    const { agentId } = input;
    // Active Collections of the workspace, as the edit checked them with their rows held in share mode; read again
    // here for their names now, by id (ADR-0026).
    const known: Named[] = (await holdCollectionStates(tx, auth, input.collectionIds)).map((state) => ({
      collectionId: state.id,
      name: state.name,
    }));
    const knownIds = known.map((collection) => collection.collectionId);
    const notices: RoomNotice[] = [];
    for (const roomId of input.roomIds) {
      const status = await findRoomAgentStatus(tx, auth, roomId, agentId);
      // A suspended agent keeps no Collection in the Room (its suspension took them out): what it knows comes in whole,
      // or not at all.
      const kept = await listAgentRoomCollectionIds(tx, auth, roomId, agentId);
      const inRoom = new Set(await listRoomCollectionIds(tx, auth, roomId));
      const newToRoom = knownIds.filter((collectionId) => !inRoom.has(collectionId));
      const userIds = await listActiveMemberIds(tx, auth, roomId);
      const roles = await findActiveRoles(tx, auth, userIds);
      // ADR-0054: the grants in one call, by grant id, after the Collections' rows.
      const grants = await holdGrantsTo(tx, auth, newToRoom, userIds);
      const activeMembers = userIds.map((userId) => ({
        userId,
        role: roles.get(userId) ?? null,
        grantedCollectionIds: grants.filter((grant) => grant.userId === userId).map((grant) => grant.collectionId),
      }));
      const decision = canChangeRoomPermissions({ addedCollectionIds: newToRoom }, { activeMembers });
      const now = deps.clock.now();
      const author = { type: "user" as const, id: auth.userId };
      const leaving = decision.allowed ? kept.filter((collectionId) => !knownIds.includes(collectionId)) : kept;
      // Allowed with the edit, under the Room's lock, with an id nobody has yet: nothing refuses it.
      const append = (event: Parameters<typeof appendEventIn>[3]) =>
        appendEventIn(tx, deps, auth, event, { authorize: async () => ok(undefined) });
      const seqBefore = await findLastSeq(tx, auth, roomId);
      if (!decision.allowed && status === "active") {
        await setRoomAgentSuspended(tx, auth, { roomId, agentId, suspendedAt: now });
        const lacking = new Set(activeMembers.flatMap((member) => missingCollections(member, newToRoom)));
        await append({
          roomId,
          eventId: uuidv7(now),
          type: "agent.suspended",
          author,
          payload: {
            agentId,
            name: input.name,
            collections: known.filter((collection) => lacking.has(collection.collectionId)),
            userIds: decision.userIds,
          },
        });
      }
      if (decision.allowed && status === "suspended") {
        await setRoomAgentSuspended(tx, auth, { roomId, agentId, suspendedAt: null });
        await append({
          roomId,
          eventId: uuidv7(now),
          type: "agent.reinstated",
          author,
          payload: { agentId, name: input.name },
        });
      }
      // What leaves the Room: its rows go, and the permissions narrow for each Collection no other row keeps.
      await markAgentRoomCollectionsLeft(tx, auth, { roomId, agentId, collectionIds: leaving, now });
      const stays = new Set(await listRoomCollectionIds(tx, auth, roomId));
      const removed = [];
      // By id, their names now; a Collection removed from the Library since keeps its row and its name.
      for (const state of await holdCollectionStates(tx, auth, leaving)) {
        const collection = { collectionId: state.id, name: state.name };
        removed.push(
          stays.has(state.id)
            ? collection
            : { ...collection, permissionsVersion: await incrementPermissionsVersion(tx, auth, roomId) },
        );
      }
      // What comes in, where every active member reads it: its rows, and a version for each one new to the Room.
      const adding = decision.allowed ? known.filter((collection) => !kept.includes(collection.collectionId)) : [];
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
      await appendCollectionEvents(tx, deps, auth, "collection.removed", { roomId, agentId }, removed);
      await appendCollectionEvents(tx, deps, auth, "collection.added", { roomId, agentId }, added);
      // One notice, the Room's last seq, tells whoever follows it to read every event written here.
      const seq = await findLastSeq(tx, auth, roomId);
      if (seq > seqBefore) notices.push({ roomId, seq });
    }
    return notices;
  },

  async announce(deps, notices) {
    for (const notice of notices) await announceRoomEvent(deps, notice);
  },
};
