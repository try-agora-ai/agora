import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { listFolderDataSourceIds } from "./connections.repo.ts";
import type { CollectionItemRecord } from "./library.repo.ts";

/** What the Owner chose: a whole data source, without `nodeId`, or a node of it. */
export type CollectionItemInput = { dataSourceId: string; nodeId?: string | undefined };

export type ItemRefusal = { code: "data_source_not_found" } | { code: "node_not_found" };

const keyOf = (item: { dataSourceId: string; nodeId?: string | null | undefined }) =>
  `${item.dataSourceId}\u0000${item.nodeId ?? ""}`;

/**
 * Checks each chosen item against the Core and takes its title from it (#245): the data source must be the workspace's,
 * and the node one the Core has now. #911: a Collection's folder is never chosen, not even by its own Collection: its
 * files join it only by being sent there. The same item chosen twice counts once. Called before the transaction: the Core
 * may answer slowly, and nothing is locked yet.
 */
export async function resolveItems(
  deps: Pick<Deps, "db" | "libraryIndex">,
  auth: AuthContext,
  items: CollectionItemInput[],
): Promise<Result<CollectionItemRecord[], ItemRefusal>> {
  const unique = [...new Map(items.map((item) => [keyOf(item), item])).values()];
  if (unique.length === 0) return ok([]);
  const folders = await listFolderDataSourceIds(deps.db, auth);
  const listed = await deps.libraryIndex.listDataSources(auth.workspaceId);
  const sources = new Map(listed.filter((s) => !folders.has(s.id)).map((s) => [s.id, s]));
  const resolved: CollectionItemRecord[] = [];
  const bySource = Map.groupBy(unique, (item) => item.dataSourceId);
  for (const [dataSourceId, chosen] of bySource) {
    const source = sources.get(dataSourceId);
    if (!source) return err({ code: "data_source_not_found" });
    const nodeIds = chosen.flatMap((item) => (item.nodeId === undefined ? [] : [item.nodeId]));
    if (nodeIds.length < chosen.length)
      resolved.push({ dataSourceId, nodeId: null, title: source.name, nodeKind: null });
    if (nodeIds.length === 0) continue;
    const found = await deps.libraryIndex.findNodes(auth.workspaceId, dataSourceId, nodeIds);
    if (!found) return err({ code: "data_source_not_found" });
    const nodes = new Map(found.map((node) => [node.id, node]));
    for (const nodeId of nodeIds) {
      const node = nodes.get(nodeId);
      if (!node) return err({ code: "node_not_found" });
      resolved.push({ dataSourceId, nodeId, title: node.title, nodeKind: node.kind });
    }
  }
  return ok(resolved);
}

/** The items to take out and to put in, to go from `current` to `wanted`; an item in both is left as it is. */
export function diffItems(
  current: CollectionItemRecord[],
  wanted: CollectionItemRecord[],
): { removed: CollectionItemRecord[]; added: CollectionItemRecord[] } {
  const currentKeys = new Set(current.map(keyOf));
  const wantedKeys = new Set(wanted.map(keyOf));
  return {
    removed: current.filter((item) => !wantedKeys.has(keyOf(item))),
    added: wanted.filter((item) => !currentKeys.has(keyOf(item))),
  };
}
