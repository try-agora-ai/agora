import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { mustExist } from "../../platform/must-exist.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findVisibleCollection } from "./collection-access.ts";
import { type CollectionView, toCollectionView } from "./collection-view.ts";
import { listFolderDataSourceIds } from "./connections.repo.ts";
import { listMaintainers } from "./grants.repo.ts";
import { listItemRecords } from "./library.repo.ts";

/** The Collection with its items, for an Owner or a member with an active grant; anyone else gets not found (#245). */
export async function getCollection(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  collectionId: string,
): Promise<Result<CollectionView, { code: "collection_not_found" }>> {
  const visible = await findVisibleCollection(deps.db, auth, collectionId);
  if (!visible) return err({ code: "collection_not_found" });
  const items = await listItemRecords(deps.db, auth, [collectionId]);
  const maintainers = await listMaintainers(deps.db, auth, [collectionId]);
  return ok(
    toCollectionView(
      visible.record,
      mustExist(items.get(collectionId)),
      visible.role,
      visible.isMaintainer,
      maintainers.map(({ id, name }) => ({ id, name })),
      await listFolderDataSourceIds(deps.db, auth),
    ),
  );
}
