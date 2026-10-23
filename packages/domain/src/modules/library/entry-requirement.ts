import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { findActiveRole } from "../identity/index.ts";
import { missingCollections } from "../policy/index.ts";
import { findCollectionsAnsweredWith } from "../rooms/index.ts";
import { holdGrantedCollectionIds } from "./grants.repo.ts";
import { listRoomCollectionRecords } from "./room-collections.repo.ts";

/**
 * #301: the Room's entry requirement, the Collections a person must read to be in it, and those of them the person
 * does not read. Required: the Collections linked now, and the unlinked ones an agent answered with while they were
 * linked (#3, P9), by id. Computed at each call, from the log and the links (ADR-0053). It decides nothing about who
 * asks: the caller has already decided they may, and calls it in the transaction that holds the Room's lock, so the
 * links stay as read; the person's grants are held `FOR SHARE` until that transaction ends.
 */
export async function findEntryRequirement(
  tx: Tx,
  auth: AuthContext,
  input: { roomId: string; userId: string },
): Promise<{ required: string[]; missing: string[] }> {
  const linked = (await listRoomCollectionRecords(tx, auth, input.roomId)).map((record) => record.collectionId);
  const answered = await findCollectionsAnsweredWith(tx, auth, input.roomId);
  const required = [...new Set([...linked, ...answered])].sort();
  const role = await findActiveRole(tx, auth, input.userId);
  // An Owner reads every Collection by role: their grants are not read.
  const granted = role === "member" ? await holdGrantedCollectionIds(tx, auth, input.userId) : [];
  return { required, missing: missingCollections({ role, grantedCollectionIds: granted }, required) };
}
