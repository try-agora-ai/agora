import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { mustExist } from "../../platform/must-exist.ts";
import { findActiveRole } from "../identity/index.ts";
import { canManageLibrary, canSeeCollection } from "../policy/index.ts";
import { type CollectionView, toCollectionView } from "./collection-view.ts";
import { listFolderDataSourceIds } from "./connections.repo.ts";
import { findGrantedCollectionIds, listMaintainers } from "./grants.repo.ts";
import { countCollectionReach, listCollectionRecords, listItemRecords } from "./library.repo.ts";

/**
 * A Collection of the list, with how far it reaches (#285): the people given access and the Rooms it is in, only for
 * an Owner. A member is told neither: the Rooms would count ones they are not in.
 */
export type ListedCollection = CollectionView & { peopleWithAccess: number | null; roomCount: number | null };

/**
 * The Collections the person sees, by name (#245): every active one for an Owner, only the ones with an active grant
 * for a member. `canCreate` says whether "New Collection" shows.
 */
export async function listCollections(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
): Promise<{ collections: ListedCollection[]; canCreate: boolean }> {
  const role = await findActiveRole(deps.db, auth, auth.userId);
  if (!role) return { collections: [], canCreate: false };
  const granted = new Set(await findGrantedCollectionIds(deps.db, auth, auth.userId));
  const records = (await listCollectionRecords(deps.db, auth)).filter((record) =>
    canSeeCollection({ role }, { hasActiveGrant: granted.has(record.id), audience: record.audience }),
  );
  const items = await listItemRecords(
    deps.db,
    auth,
    records.map((record) => record.id),
  );
  const maintainers = await listMaintainers(
    deps.db,
    auth,
    records.map((record) => record.id),
  );
  const folders = await listFolderDataSourceIds(deps.db, auth);
  const owner = canManageLibrary({ role });
  const reach = owner ? await countCollectionReach(deps.db, auth) : new Map();
  return {
    collections: records.map((record) => ({
      ...toCollectionView(
        record,
        mustExist(items.get(record.id)),
        role,
        maintainers.some((person) => person.collectionId === record.id && person.id === auth.userId),
        maintainers.filter((person) => person.collectionId === record.id).map(({ id, name }) => ({ id, name })),
        folders,
      ),
      peopleWithAccess: reach.get(record.id)?.peopleWithAccess ?? null,
      roomCount: reach.get(record.id)?.roomCount ?? null,
    })),
    canCreate: owner,
  };
}
