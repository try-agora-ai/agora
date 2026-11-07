import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import type { IndexedDataSource, NodePage } from "../../ports/library-index.ts";
import { findActiveRole } from "../identity/index.ts";
import { canManageLibrary } from "../policy/index.ts";
import { listFolderDataSourceIds } from "./connections.repo.ts";

async function mayBrowse(deps: Pick<Deps, "db">, auth: AuthContext): Promise<boolean> {
  const role = await findActiveRole(deps.db, auth, auth.userId);
  return role !== null && canManageLibrary({ role });
}

/**
 * The data sources of the workspace, for whoever manages the Library to choose from (#245); #911: the folders of
 * Collections are left out, as each belongs to its Collection alone.
 */
export async function listLibraryDataSources(
  deps: Pick<Deps, "db" | "libraryIndex">,
  auth: AuthContext,
): Promise<Result<IndexedDataSource[], { code: "forbidden" }>> {
  if (!(await mayBrowse(deps, auth))) return err({ code: "forbidden" });
  const folders = await listFolderDataSourceIds(deps.db, auth);
  const sources = await deps.libraryIndex.listDataSources(auth.workspaceId);
  return ok(sources.filter((source) => !folders.has(source.id)));
}

/**
 * The children of a node of a data source, or its roots without `parentId`, a page at a time: the tree the Owner
 * opens while choosing the items of a Collection (#245).
 */
export async function listLibraryNodes(
  deps: Pick<Deps, "db" | "libraryIndex">,
  auth: AuthContext,
  input: { dataSourceId: string; parentId?: string | undefined; cursor?: string | undefined },
): Promise<Result<NodePage, { code: "forbidden" } | { code: "data_source_not_found" }>> {
  if (!(await mayBrowse(deps, auth))) return err({ code: "forbidden" });
  // #911: a Collection's folder is not browsed, as if it did not exist.
  if ((await listFolderDataSourceIds(deps.db, auth)).has(input.dataSourceId))
    return err({ code: "data_source_not_found" });
  const page = await deps.libraryIndex.listNodes(auth.workspaceId, input.dataSourceId, input);
  if (!page) return err({ code: "data_source_not_found" });
  return ok(page);
}
