import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findActiveRole, findActiveRoles } from "../identity/index.ts";
import { type CollectionAccessFacts, canSeeEntryRequirement, missingCollections } from "../policy/index.ts";
import {
  type EntryAccess,
  type EntryFacts,
  findCollectionsAnsweredWith,
  type NamedCollection,
  type RoomNotFound,
  requireRoomAccess,
} from "../rooms/index.ts";
import { collectionAccessFor } from "./collection-access-facts.ts";
import { findGrantedCollectionIdsOfEach, holdGrantedCollectionIds } from "./grants.repo.ts";
import { findCollectionNames, findOpenCollectionIds } from "./library.repo.ts";
import { listRoomCollectionRecords } from "./room-collections.repo.ts";

/** In the transaction that holds the Room's lock: the requirement and what the person reads, grants held `FOR SHARE`. */
async function holdEntryFacts(
  tx: Tx,
  auth: AuthContext,
  input: { roomId: string; userId: string },
): Promise<EntryFacts> {
  const required = await findRequiredCollectionIds(tx, auth, input.roomId);
  return { required, person: await holdPersonAccess(tx, auth, input.userId) };
}

async function nameCollections(db: Db | Tx, auth: AuthContext, collectionIds: readonly string[]) {
  const names = await findCollectionNames(db, auth, collectionIds);
  return collectionIds.map((collectionId) => ({ collectionId, name: names.get(collectionId) ?? "" }));
}

/**
 * #303: what the rooms module asks to decide an entry (`canJoin`), which it cannot import from here (ADR-0047). Every
 * use case that puts a person in a Room receives it.
 */
export const entryAccess: EntryAccess = {
  hold: holdEntryFacts,
  async missingForEach(db, auth, roomId, userIds) {
    const required = await findRequiredCollectionIds(db, auth, roomId);
    const roles = await findActiveRoles(db, auth, userIds);
    const grants = await findGrantedCollectionIdsOfEach(db, auth, userIds);
    const openCollectionIds = await findOpenCollectionIds(db, auth);
    const missing = new Map<string, NamedCollection[]>();
    const named = new Map((await nameCollections(db, auth, required)).map((c) => [c.collectionId, c]));
    for (const userId of userIds) {
      const lacking = missingCollections(collectionAccessFor(userId, roles, grants, openCollectionIds), required);
      missing.set(
        userId,
        lacking.map((collectionId) => named.get(collectionId) ?? { collectionId, name: "" }),
      );
    }
    return missing;
  },
  name: nameCollections,
};

/**
 * #301: the Room's entry requirement, the Collections a person must read to be in it, and those of them the person
 * does not read. Only the Room's admin, or a reader about themself, learns it (`canSeeEntryRequirement`); anyone else
 * gets `room_not_found`, as for a Room that does not exist. Called in the transaction that holds the Room's lock, so
 * the links stay as read; the person's grants are held `FOR SHARE` until that transaction ends.
 */
export async function findEntryRequirement(
  deps: { db: Tx; logger: Deps["logger"] },
  auth: AuthContext,
  input: { roomId: string; userId: string },
): Promise<Result<{ required: string[]; missing: string[] }, RoomNotFound>> {
  const access = await requireRoomAccess(deps, auth, input.roomId);
  if (!access.ok) return access;
  if (!canSeeEntryRequirement(auth, access.value, input.userId)) return err({ code: "room_not_found" });
  const tx = deps.db;
  const required = await findRequiredCollectionIds(tx, auth, input.roomId);
  return ok({ required, missing: await findMissingCollections(tx, auth, input.userId, required) });
}

/**
 * The Room's entry requirement by id, in order, without asking who wants it (ADR-0053): the Collections linked now,
 * and the unlinked ones an agent answered with while they were linked (#3, P9). For the callers in this module that
 * already decided, under the Room's lock, as the suspension and the return of a member (#304) and an entry (#303), or
 * for a list read without a lock.
 */
export async function findRequiredCollectionIds(db: Db | Tx, auth: AuthContext, roomId: string): Promise<string[]> {
  const linked = (await listRoomCollectionRecords(db, auth, roomId)).map((record) => record.collectionId);
  const answered = await findCollectionsAnsweredWith(db, auth, roomId);
  return [...new Set([...linked, ...answered])].sort();
}

/** What the person reads now, with their grants held `FOR SHARE` until the transaction ends. */
async function holdPersonAccess(tx: Tx, auth: AuthContext, userId: string): Promise<CollectionAccessFacts> {
  const role = await findActiveRole(tx, auth, userId);
  // An Owner reads every Collection by role: their grants are not read.
  // Stryker disable next-line ConditionalExpression: an Owner reads every Collection by role and a person not in the workspace holds no grant, so reading their grants or not decides the same.
  // Stryker disable next-line LogicalOperator: an Owner reads every Collection by role and a person not in the workspace holds no grant, so reading their grants or not decides the same.
  // Stryker disable next-line StringLiteral: an Owner reads every Collection by role and a person not in the workspace holds no grant, so reading their grants or not decides the same.
  // Stryker disable next-line ArrayDeclaration: an Owner reads every Collection by role and a person not in the workspace holds no grant, so reading their grants or not decides the same.
  const granted = role !== null && role !== "owner" ? await holdGrantedCollectionIds(tx, auth, userId) : [];
  return { role, grantedCollectionIds: granted, openCollectionIds: await findOpenCollectionIds(tx, auth) };
}

/** Those of `required` the person does not read now, with their grants held `FOR SHARE` until the transaction ends. */
export async function findMissingCollections(
  tx: Tx,
  auth: AuthContext,
  userId: string,
  required: readonly string[],
): Promise<string[]> {
  return missingCollections(await holdPersonAccess(tx, auth, userId), required);
}
