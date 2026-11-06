import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { findActiveRole, findActiveRoles, findPeopleNames } from "../identity/index.ts";
import { missingCollections } from "../policy/index.ts";
import { listActiveMemberIds } from "../rooms/index.ts";
import { findGrantedCollectionIdsOfEach } from "./grants.repo.ts";
import { findOpenCollectionIds } from "./library.repo.ts";

export type MissingKnowledgeAccess = {
  userId: string;
  name: string;
  collections: Array<{ id: string; name: string }>;
  hiddenCollectionCount: number;
};

/** ADR-0082: recompute from current access; a partial grant need not write another suspension event. */
export async function missingKnowledgeAccess(
  tx: Tx,
  auth: AuthContext,
  roomId: string,
  collections: Array<{ id: string; name: string }>,
): Promise<MissingKnowledgeAccess[]> {
  const userIds = await listActiveMemberIds(tx, auth, roomId);
  const roles = await findActiveRoles(tx, auth, userIds);
  const grants = await findGrantedCollectionIdsOfEach(tx, auth, [...new Set([...userIds, auth.userId])]);
  const openCollectionIds = await findOpenCollectionIds(tx, auth);
  const names = await findPeopleNames(tx, auth, userIds);
  const collectionIds = collections.map((collection) => collection.id);
  const grantedTo = (userId: string) => collectionIds.filter((id) => grants.get(userId)?.includes(id));
  const hidden = new Set(
    missingCollections(
      {
        role: await findActiveRole(tx, auth, auth.userId),
        grantedCollectionIds: grantedTo(auth.userId),
        openCollectionIds,
      },
      collectionIds,
    ),
  );
  return [...names].flatMap(([userId, name]) => {
    const missing = missingCollections(
      { role: roles.get(userId) ?? null, grantedCollectionIds: grantedTo(userId), openCollectionIds },
      collectionIds,
    );
    if (missing.length === 0) return [];
    return [
      {
        userId,
        name,
        collections: collections
          .filter((collection) => missing.includes(collection.id) && !hidden.has(collection.id))
          .map((collection) => ({ id: collection.id, name: collection.name })),
        hiddenCollectionCount: missing.filter((id) => hidden.has(id)).length,
      },
    ];
  });
}
