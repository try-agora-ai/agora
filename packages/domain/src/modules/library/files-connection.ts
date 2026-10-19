import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { holdActiveRole } from "../identity/index.ts";
import { canManageLibrary } from "../policy/index.ts";
import { findFilesConnection, insertFilesConnectionIfMissing, setConnectionDataSource } from "./connections.repo.ts";

/** The Connection of the files, with its data source in the Core. */
export type FilesConnection = { id: string; dataSourceId: string };

/**
 * The Connection of the files of the workspace, created by the first file sent (#246), for whoever manages the
 * Library. The row is created in a transaction, where the unique index leaves one under concurrency; the data source in
 * the Core is created outside it (no call to another service holds the workspace row), by a call the Core answers with
 * the same data source for the same Connection.
 */
export async function ensureFilesConnection(
  deps: Pick<Deps, "db" | "clock" | "libraryIndex">,
  auth: AuthContext,
): Promise<Result<FilesConnection, { code: "forbidden" }>> {
  const now = deps.clock.now();
  const found = await deps.db.transaction(async (tx) => {
    // The role as it is now, under the workspace row (ADR-0026): the session's may be from before a demotion.
    const role = await holdActiveRole(tx, auth, auth.userId);
    if (!role || !canManageLibrary({ role })) return err({ code: "forbidden" as const });
    await insertFilesConnectionIfMissing(tx, auth, { id: uuidv7(now), name: "Files", now });
    const connection = await findFilesConnection(tx, auth);
    // The insert above leaves one, its own or the one of whoever won the unique index.
    if (!connection) throw new Error("The Connection of the files is missing right after it was inserted");
    return ok(connection);
  });
  if (!found.ok) return found;
  const connection = found.value;
  if (connection.dataSourceId !== null) return ok({ id: connection.id, dataSourceId: connection.dataSourceId });

  const dataSourceId = await deps.libraryIndex.ensureDataSource(auth.workspaceId, {
    connectionId: toPublicId("connection", connection.id),
    name: connection.name,
    kind: "upload",
  });
  await setConnectionDataSource(deps.db, auth, connection.id, dataSourceId);
  return ok({ id: connection.id, dataSourceId });
}
