import type { AuthContext, WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { listMemberRecords } from "../identity/index.ts";
import { canMaintainCollection, canSeeCollection } from "../policy/index.ts";
import { findVisibleCollection } from "./collection-access.ts";
import { hasActiveGrant } from "./grants.repo.ts";
import { holdCollectionStates, listCollectionRecords } from "./library.repo.ts";

/** ADR-0116: the Library owns audience resolution, including inherited group grants and current workspace roles. */
export async function readPropagationAudience(db: Db | Tx, scope: WorkspaceScope) {
  const people = await listMemberRecords(db, scope);
  const collections = await listCollectionRecords(db, scope);
  const readers = new Map<string, AuthContext[]>();
  for (const collection of collections) {
    const allowed: AuthContext[] = [];
    for (const person of people) {
      if (
        canSeeCollection(person, {
          audience: collection.audience,
          hasActiveGrant: await hasActiveGrant(db, scope, collection.id, person.userId),
        })
      )
        allowed.push({ workspaceId: scope.workspaceId, userId: person.userId, role: person.role });
    }
    readers.set(collection.id, allowed);
  }
  return { collections, readers };
}

export async function visiblePropagationCollection(db: Db | Tx, auth: AuthContext, collectionId: string) {
  const seen = await findVisibleCollection(db, auth, collectionId);
  return seen && { ...seen.record, canConfigure: canMaintainCollection({ role: seen.role }, seen) };
}

/** Workspace and Room locks are already held; Collection audience/grant writers follow the same order. */
export async function holdPropagationCollections(tx: Tx, scope: WorkspaceScope) {
  const collections = await listCollectionRecords(tx, scope);
  // These repository locks use only workspace/id; the system never borrows a human identity.
  for (const collection of [...collections].sort((a, b) => a.id.localeCompare(b.id))) {
    await holdCollectionStates(tx, scope, [collection.id]);
  }
}
