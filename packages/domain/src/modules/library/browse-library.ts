import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import type { IndexedDataSource, NodePage } from "../../ports/library-index.ts";
import { findActiveRole } from "../identity/index.ts";
import { canManageLibrary } from "../policy/index.ts";

async function mayBrowse(deps: Pick<Deps, "db">, auth: AuthContext): Promise<boolean> {
  const role = await findActiveRole(deps.db, auth, auth.userId);
  return role !== null && canManageLibrary({ role });
}

/** The data sources of the workspace, for whoever manages the Library to choose from (#245). */
export async function listLibraryDataSources(
  deps: Pick<Deps, "db" | "libraryIndex">,
  auth: AuthContext,
): Promise<Result<IndexedDataSource[], { code: "forbidden" }>> {
  if (!(await mayBrowse(deps, auth))) return err({ code: "forbidden" });
  return ok(await deps.libraryIndex.listDataSources(auth.workspaceId));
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
  const page = await deps.libraryIndex.listNodes(auth.workspaceId, input.dataSourceId, input);
  if (!page) return err({ code: "data_source_not_found" });
  return ok(page);
}
