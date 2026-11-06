import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { findActiveRoles } from "../identity/index.ts";
import type { CollectionAccessFacts } from "../policy/index.ts";
import { listActiveMemberIds } from "../rooms/index.ts";
import { holdGrantHolders } from "./grants.repo.ts";
import { findOpenCollectionIds } from "./library.repo.ts";

/**
 * #301: whether each active member of the Room reads the Collection, the facts of `canChangeRoomPermissions`. Called
 * under the Room's lock, after the workspace's row is held `FOR SHARE` (roles stay as read) and the Collection's
 * (ADR-0026, order of locks); the grants read are held `FOR SHARE` until the transaction ends.
 */
export async function holdMembersAccess(
  tx: Tx,
  auth: AuthContext,
  roomId: string,
  collectionId: string,
): Promise<Array<CollectionAccessFacts & { userId: string }>> {
  const userIds = await listActiveMemberIds(tx, auth, roomId);
  const roles = await findActiveRoles(tx, auth, userIds);
  const holders = await holdGrantHolders(tx, auth, collectionId, userIds);
  const openCollectionIds = await findOpenCollectionIds(tx, auth);
  return userIds.map((userId) => ({
    userId,
    openCollectionIds,
    role: roles.get(userId) ?? null,
    grantedCollectionIds: holders.has(userId) ? [collectionId] : [],
  }));
}
