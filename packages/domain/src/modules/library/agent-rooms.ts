import { toPublicId } from "@agora/contracts";
import { uuidv7 } from "../../platform/ids.ts";
import { ok } from "../../platform/result.ts";
import type { AgentRooms, RoomNotice } from "../agents/index.ts";
import { findActiveRoles } from "../identity/index.ts";
import { canChangeRoomPermissions, missingCollections } from "../policy/index.ts";
import {
  announceRoomEvent,
  appendCollectionEvents,
  appendEventIn,
  findLastAgentSuspension,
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

/** The same ids, both in id order: the Collections as `holdCollectionStates` reads them, the people as the policy. */
const sameIds = (one: readonly string[], other: readonly string[]) => JSON.stringify(one) === JSON.stringify(other);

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
    // First what each Room has, under its lock, and who its active members are.
    const rooms = [];
    for (const roomId of input.roomIds) {
      const inRoom = new Set(await listRoomCollectionIds(tx, auth, roomId));
      rooms.push({
        roomId,
        status: await findRoomAgentStatus(tx, auth, roomId, agentId),
        // A suspended agent keeps no Collection in the Room (its suspension took them out): what it knows comes in
        // whole, or not at all.
        kept: await listAgentRoomCollectionIds(tx, auth, roomId, agentId),
        newToRoom: knownIds.filter((collectionId) => !inRoom.has(collectionId)),
        userIds: await listActiveMemberIds(tx, auth, roomId),
      });
    }
    // ADR-0054: the grants of every Room's members to what the agent knows, in one call, by grant id, after the
    // Collections' rows. Room by Room, the calls would take a person's grants out of id order, and a grant or a revoke
    // of another of their grants, taking them all in order, would wait for the edit while it waited for that change.
    const everyone = [...new Set(rooms.flatMap((one) => one.userIds))];
    const grants = await holdGrantsTo(tx, auth, knownIds, everyone);
    const roles = await findActiveRoles(tx, auth, everyone);
    const notices: RoomNotice[] = [];
    for (const { roomId, status, kept, newToRoom, userIds } of rooms) {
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
      let access: RoomNotice["access"];
      if (!decision.allowed) {
        const lacking = new Set(activeMembers.flatMap((member) => missingCollections(member, newToRoom)));
        const collections = known.filter((collection) => lacking.has(collection.collectionId));
        const last = status === "suspended" ? await findLastAgentSuspension(tx, auth, roomId, agentId) : undefined;
        // N3 of the review: suspended again when what it lacks, or who lacks it, changed; the log tells the latest.
        const changed =
          last === undefined || !sameIds(last.collectionIds, [...lacking]) || !sameIds(last.userIds, decision.userIds);
        if (changed) {
          // Since its latest suspension.
          await setRoomAgentSuspended(tx, auth, { roomId, agentId, suspendedAt: now });
          await append({
            roomId,
            eventId: uuidv7(now),
            type: "agent.suspended",
            author,
            payload: { agentId, name: input.name, collections, userIds: decision.userIds },
          });
          access = { result: "agent_suspended", missingCount: decision.userIds.length };
        }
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
        access = { result: "agent_reinstated" };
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
      if (seq > seqBefore) notices.push({ roomId, seq, ...(access && { access }) });
    }
    return notices;
  },

  async announce(deps, auth, { agentId, notices }) {
    for (const { access, ...notice } of notices) {
      await announceRoomEvent(deps, notice);
      // ADR-0082 (observability): the source of the counter by result; ids and a count, never a name (ADR-0014).
      if (access) {
        deps.logger.info("room agent access changed", {
          roomId: toPublicId("room", notice.roomId),
          agentId: toPublicId("agent", agentId),
          actorId: toPublicId("user", auth.userId),
          seq: notice.seq,
          ...access,
        });
      }
    }
  },
};
