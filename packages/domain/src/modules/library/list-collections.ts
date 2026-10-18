import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { findActiveRole } from "../identity/index.ts";
import { canManageLibrary, canSeeCollection } from "../policy/index.ts";
import { type CollectionView, toCollectionView } from "./collection-view.ts";
import { findGrantedCollectionIds } from "./grants.repo.ts";
import { listCollectionRecords, listItemRecords } from "./library.repo.ts";

/**
 * The Collections the person sees, by name (#245): every active one for an Owner, only the ones with an active grant
 * for a member. `canCreate` says whether "New Collection" shows.
 */
export async function listCollections(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
): Promise<{ collections: CollectionView[]; canCreate: boolean }> {
  const role = await findActiveRole(deps.db, auth, auth.userId);
  if (!role) return { collections: [], canCreate: false };
  const granted = new Set(await findGrantedCollectionIds(deps.db, auth, auth.userId));
  const records = (await listCollectionRecords(deps.db, auth)).filter((record) =>
    canSeeCollection({ role }, { hasActiveGrant: granted.has(record.id) }),
  );
  const items = await listItemRecords(
    deps.db,
    auth,
    records.map((record) => record.id),
  );
  return {
    collections: records.map((record) => toCollectionView(record, items.get(record.id) ?? [], role)),
    canCreate: canManageLibrary({ role }),
  };
}
