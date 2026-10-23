import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findActiveRole } from "../identity/index.ts";
import { canSeeEntryRequirement, missingCollections } from "../policy/index.ts";
import { findCollectionsAnsweredWith, type RoomNotFound, requireRoomAccess } from "../rooms/index.ts";
import { holdGrantedCollectionIds } from "./grants.repo.ts";
import { listRoomCollectionRecords } from "./room-collections.repo.ts";

/**
 * #301: the Room's entry requirement, the Collections a person must read to be in it, and those of them the person
 * does not read. Required: the Collections linked now, and the unlinked ones an agent answered with while they were
 * linked (#3, P9), by id. Computed at each call, from the log and the links (ADR-0053). Only the Room's admin, or a
 * reader about themself, learns it (`canSeeEntryRequirement`); anyone else gets `room_not_found`, as for a Room that
 * does not exist. Called in the transaction that holds the Room's lock, so the links stay as read; the person's
 * grants are held `FOR SHARE` until that transaction ends.
 */
export async function findEntryRequirement(
  deps: { db: Tx; logger: Deps["logger"] },
  auth: AuthContext,
  input: { roomId: string; userId: string },
): Promise<Result<{ required: string[]; missing: string[] }, RoomNotFound>> {
  const tx = deps.db;
  const access = await requireRoomAccess(deps, auth, input.roomId);
  if (!access.ok) return access;
  if (!canSeeEntryRequirement(auth, access.value, input.userId)) return err({ code: "room_not_found" });
  const required = await findRequiredCollectionIds(tx, auth, input.roomId);
  return ok({ required, missing: await findMissingCollections(tx, auth, input.userId, required) });
}

/**
 * The Room's entry requirement by id, in order, without asking who wants it: for the callers in this module that
 * already decided, under the Room's lock, as the suspension and the return of a member (#304).
 */
export async function findRequiredCollectionIds(tx: Tx, auth: AuthContext, roomId: string): Promise<string[]> {
  const linked = (await listRoomCollectionRecords(tx, auth, roomId)).map((record) => record.collectionId);
  const answered = await findCollectionsAnsweredWith(tx, auth, roomId);
  return [...new Set([...linked, ...answered])].sort();
}

/**
 * Those of `required` the person does not read now, with their grants held `FOR SHARE` until the transaction ends.
 * An Owner reads every Collection by role, so their grants are not read.
 */
export async function findMissingCollections(
  tx: Tx,
  auth: AuthContext,
  userId: string,
  required: readonly string[],
): Promise<string[]> {
  const role = await findActiveRole(tx, auth, userId);
  const granted = role === "member" ? await holdGrantedCollectionIds(tx, auth, userId) : [];
  return missingCollections({ role, grantedCollectionIds: granted }, required);
}
