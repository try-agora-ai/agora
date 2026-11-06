import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { findActiveRole } from "../identity/index.ts";
import { missingCollections } from "../policy/index.ts";
import { findGrantedCollectionIds } from "./grants.repo.ts";
import { findOpenCollectionIds } from "./library.repo.ts";

/**
 * #757 (ADR-0082): which of `collectionIds` the person reads now, by the rule of the Room's entry (an Owner all, a
 * member those they were granted, a former member none), for what a Room's log names to them.
 */
export async function readableCollections(tx: Tx, auth: AuthContext, collectionIds: string[]): Promise<Set<string>> {
  const role = await findActiveRole(tx, auth, auth.userId);
  const grantedCollectionIds = await findGrantedCollectionIds(tx, auth, auth.userId);
  const openCollectionIds = await findOpenCollectionIds(tx, auth);
  const missing = new Set(missingCollections({ role, grantedCollectionIds, openCollectionIds }, collectionIds));
  return new Set(collectionIds.filter((collectionId) => !missing.has(collectionId)));
}
