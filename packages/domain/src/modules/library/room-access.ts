import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { findPeopleNames } from "../identity/index.ts";
import {
  announceMemberAccessChanges,
  changeMemberAccessIn,
  findMembership,
  listRoomIdsOfPerson,
  listRoomIdsOfWorkspace,
  lockRoom,
  type RoomEvent,
} from "../rooms/index.ts";
import { findMissingCollections, findRequiredCollectionIds } from "./entry-requirement.ts";
import { findCollectionNames } from "./library.repo.ts";

type AccessChangeType = "member.suspended" | "member.reinstated";

/** One suspension or return written in a transaction, to announce and log once it commits. */
export type RoomAccessChange = { notice: { roomId: string; seq: number }; userId: string; collectionIds: string[] };

/**
 * #304: the Rooms whose entry requirement includes the Collection and where the person is `status` (active, for a
 * revoke that may suspend them; suspended, for a grant that may bring them back), by id.
 */
export async function findRoomsRequiring(
  tx: Tx,
  auth: AuthContext,
  input: { collectionId: string; userId: string },
  status: "active" | "suspended",
): Promise<string[]> {
  const requiring: string[] = [];
  for (const roomId of await listRoomIdsOfPerson(tx, auth, input.userId, status)) {
    if ((await findRequiredCollectionIds(tx, auth, roomId)).includes(input.collectionId)) requiring.push(roomId);
  }
  return requiring;
}

/**
 * ADR-0104: every Room of the workspace whose entry requirement includes the Collection, whoever is in it, by id: what
 * a change of its audience locks, so an entry into one of them waits for the change or finishes before it.
 */
export async function findRoomsRequiringCollection(tx: Tx, auth: AuthContext, collectionId: string): Promise<string[]> {
  const requiring: string[] = [];
  for (const roomId of await listRoomIdsOfWorkspace(tx, auth)) {
    if ((await findRequiredCollectionIds(tx, auth, roomId)).includes(collectionId)) requiring.push(roomId);
  }
  return requiring;
}

/** Locks each Room, in the order given (by id, so two of these never deadlock), until the transaction ends. */
export async function lockRooms(tx: Tx, auth: AuthContext, roomIds: readonly string[]): Promise<void> {
  for (const roomId of roomIds) await lockRoom(tx, auth, roomId);
}

/**
 * In each locked Room, suspends the person when they are active and lack a Collection of its entry requirement, or
 * brings them back when they are suspended and lack none (#3, P1: all of the requirement of that moment). Their
 * grants are held `FOR SHARE` meanwhile. A Room where neither applies is left as it is.
 */
export async function applyRoomAccess(
  tx: Tx,
  deps: Pick<Deps, "clock">,
  auth: AuthContext,
  input: {
    userId: string;
    roomIds: readonly string[];
    author: RoomEvent["author"];
    grantedCollectionIds?: readonly string[];
  },
): Promise<{ type: AccessChangeType; changes: RoomAccessChange[] }[]> {
  const suspended: RoomAccessChange[] = [];
  const reinstated: RoomAccessChange[] = [];
  const name = (await findPeopleNames(tx, auth, [input.userId])).get(input.userId) ?? "";
  for (const roomId of input.roomIds) {
    const membership = await findMembership(tx, auth, roomId, input.userId);
    if (!membership) continue;
    const required = await findRequiredCollectionIds(tx, auth, roomId);
    const missing = await findMissingCollections(tx, auth, input.userId, required);
    const type =
      membership.status === "active" && missing.length > 0
        ? "member.suspended"
        : membership.status === "suspended" && missing.length === 0
          ? "member.reinstated"
          : null;
    if (type === null) continue;
    // On a return, the Collections of the Room whose grants brought the person back; on a suspension, all they lack.
    const collectionIds =
      type === "member.suspended"
        ? missing
        : (input.grantedCollectionIds ?? []).filter((collectionId) => required.includes(collectionId));
    const names = await findCollectionNames(tx, auth, collectionIds);
    const collections = collectionIds.map((collectionId) => ({ collectionId, name: names.get(collectionId) ?? "" }));
    const notice = await changeMemberAccessIn(tx, deps, auth, type, {
      roomId,
      userId: input.userId,
      name,
      collections,
      author: input.author,
    });
    if (notice)
      (type === "member.suspended" ? suspended : reinstated).push({ notice, userId: input.userId, collectionIds });
  }
  return [
    { type: "member.suspended", changes: suspended },
    { type: "member.reinstated", changes: reinstated },
  ];
}

/** After the commit: the notices and the log lines of what `applyRoomAccess` wrote. */
export async function announceRoomAccess(
  deps: Pick<Deps, "redis" | "logger">,
  auth: AuthContext,
  applied: Awaited<ReturnType<typeof applyRoomAccess>>,
): Promise<{ suspended: number; reinstated: number }> {
  for (const { type, changes } of applied) await announceMemberAccessChanges(deps, auth, type, changes);
  const count = (type: AccessChangeType) =>
    applied.reduce((sum, one) => sum + (one.type === type ? one.changes.length : 0), 0);
  return { suspended: count("member.suspended"), reinstated: count("member.reinstated") };
}
