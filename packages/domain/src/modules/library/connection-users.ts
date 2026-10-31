import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findActiveRole } from "../identity/index.ts";
import { canManageLibrary } from "../policy/index.ts";
import { findSyncedConnection } from "./connections.repo.ts";
import { listCollectionsOfDataSource } from "./library.repo.ts";

/**
 * #429: a Connection's "Used by", the Collections that hold any of its content, for whoever manages the Library.
 * Anyone else, and a Connection of another workspace or removed, gets the same answer as for one that does not exist.
 */
export async function listConnectionUsers(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  connectionId: string,
): Promise<Result<Array<{ id: string; name: string }>, { code: "connection_not_found" }>> {
  const role = await findActiveRole(deps.db, auth, auth.userId);
  if (!role || !canManageLibrary({ role })) return err({ code: "connection_not_found" });
  const connection = await findSyncedConnection(deps.db, auth, connectionId);
  if (!connection) return err({ code: "connection_not_found" });
  // A Connection whose data source the Core has not given yet holds nothing a Collection could have chosen.
  if (connection.dataSourceId === null) return ok([]);
  return ok(await listCollectionsOfDataSource(deps.db, auth, connection.dataSourceId));
}
