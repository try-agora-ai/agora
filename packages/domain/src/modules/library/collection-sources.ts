import type { WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { listCollectionRecords, listItemRecords } from "./library.repo.ts";

/**
 * #1319: the active Collections of the workspace, by name, each with the data sources it chose, whole (`nodeId` null)
 * or a node of them: what the storage snapshot's sums by Collection are read from.
 */
export async function listCollectionSources(
  db: Db,
  auth: WorkspaceScope,
): Promise<
  Array<{ collectionId: string; name: string; items: Array<{ dataSourceId: string; nodeId: string | null }> }>
> {
  const collections = await listCollectionRecords(db, auth);
  const items = await listItemRecords(
    db,
    auth,
    collections.map((collection) => collection.id),
  );
  return collections.map((collection) => ({
    collectionId: collection.id,
    name: collection.name,
    items: (items.get(collection.id) ?? []).map(({ dataSourceId, nodeId }) => ({ dataSourceId, nodeId })),
  }));
}
