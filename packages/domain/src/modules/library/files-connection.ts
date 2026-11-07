import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { holdActiveRole } from "../identity/index.ts";
import { canManageLibrary } from "../policy/index.ts";
import { findFilesConnection, insertFilesConnectionIfMissing, setConnectionDataSource } from "./connections.repo.ts";

/** The Connection of the files, with its data source in the Core. */
export type FilesConnection = { id: string; dataSourceId: string };

/** Whether the person may send a file to the Library: an Owner, by the role as it is now. */
async function managesLibrary(tx: Tx, auth: AuthContext): Promise<Result<void, { code: "forbidden" }>> {
  // The role as it is now, under the workspace row (ADR-0026): the session's may be from before a demotion.
  const role = await holdActiveRole(tx, auth, auth.userId);
  return role && canManageLibrary({ role }) ? ok(undefined) : err({ code: "forbidden" });
}

/**
 * The Connection of the files of the workspace, created by the first file sent (#246), for whoever `authorize` lets
 * send: by default whoever manages the Library; #911: with `collectionId`, the folder of that Collection, for whoever
 * maintains it. `authorize` runs first in the transaction, so it takes the workspace row before anything else
 * (ADR-0054). The row is created in a transaction, where the unique index leaves one under concurrency; the data source
 * in the Core is created outside it (no call to another service holds the workspace row), by a call the Core answers
 * with the same data source for the same Connection.
 */
export async function ensureFilesConnection<E extends { code: string } = { code: "forbidden" }>(
  deps: Pick<Deps, "db" | "clock" | "libraryIndex">,
  auth: AuthContext,
  authorize: (tx: Tx, auth: AuthContext) => Promise<Result<unknown, E | { code: "forbidden" }>> = managesLibrary,
  collectionId?: string,
): Promise<Result<FilesConnection, E | { code: "forbidden" }>> {
  const now = deps.clock.now();
  const found = await deps.db.transaction(async (tx) => {
    const allowed = await authorize(tx, auth);
    if (!allowed.ok) return allowed;
    // #955: a folder is named apart from the workspace's Files, as the Core names its data source after it.
    const name = collectionId === undefined ? "Files" : "Collection files";
    await insertFilesConnectionIfMissing(tx, auth, { id: uuidv7(now), name, now, collectionId });
    const connection = await findFilesConnection(tx, auth, collectionId);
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
