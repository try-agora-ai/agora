import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { holdActiveRole } from "../identity/index.ts";
import { canManageLibrary } from "../policy/index.ts";
import { insertRemovalEntry } from "../rooms/index.ts";
import { type ConnectionRecord, findFilesConnection } from "./connections.repo.ts";
import { logRemoval, type SourceInUse, takeOutOfCollections } from "./source-removal.ts";

type RemoveFileError =
  | { code: "file_not_found" }
  | { code: "forbidden" }
  | SourceInUse
  | { code: "source_unavailable" };

/**
 * #316: an Owner removes a file sent to the Library. The file must be one the Connectors still list in the workspace:
 * then, in a transaction under the workspace's row (ADR-0026) and the Collections it feeds, unless a Collection linked
 * to a Room chose it, alone or with every file, the items that chose it are marked removed. Then the Connectors take it
 * out of the Core, with a version (#288), and out of the list; and the log of audit gets the removal once. A file they
 * no longer list was removed before, or is not of the workspace: no Room is asked about it, and the Connectors answer
 * which, a removal done or 404. So repeating a removal answers as the first did, and the entry is written once.
 */
export async function removeLibraryFile(
  deps: Pick<Deps, "db" | "clock" | "logger" | "librarySources">,
  auth: AuthContext,
  fileId: string,
): Promise<Result<void, RemoveFileError>> {
  const now = deps.clock.now();
  const files = await findFilesConnection(deps.db, auth);
  const allowed = await deps.db.transaction((tx) => mayRemove(tx, auth, files));
  if (!allowed.ok) {
    logRemoval(deps, auth, { fileId }, allowed.error.code === "file_not_found" ? "not_found" : allowed.error.code);
    return allowed;
  }
  const listed = await deps.librarySources.isFileListed(auth.workspaceId, allowed.value.id, fileId);
  if (!listed.ok) {
    logRemoval(deps, auth, { fileId }, listed.error.code);
    return listed;
  }
  if (listed.value) {
    const checked = await deps.db.transaction(async (tx) => {
      const still = await mayRemove(tx, auth, files);
      if (!still.ok) return still;
      // The file's document and node in the Core carry its public id (ADR-0046).
      return takeOutOfCollections(
        tx,
        auth,
        { dataSourceId: still.value.dataSourceId, nodeId: toPublicId("file", fileId) },
        now,
      );
    });
    if (!checked.ok) {
      logRemoval(deps, auth, { fileId }, checked.error.code === "file_not_found" ? "not_found" : checked.error.code);
      return checked;
    }
  }
  const removed = await deps.librarySources.removeFile(auth.workspaceId, fileId);
  if (!removed.ok) {
    logRemoval(deps, auth, { fileId }, removed.error.code === "file_not_found" ? "not_found" : removed.error.code);
    return removed;
  }
  await insertRemovalEntry(deps.db, auth, { id: uuidv7(now), fileId, createdAt: now });
  logRemoval(deps, auth, { fileId }, "removed");
  return ok(undefined);
}

/** Whether the person may remove a file sent: an Owner of a workspace whose files have a data source. */
async function mayRemove(
  tx: Tx,
  auth: AuthContext,
  files: ConnectionRecord | undefined,
): Promise<Result<{ id: string; dataSourceId: string }, { code: "file_not_found" } | { code: "forbidden" }>> {
  const role = await holdActiveRole(tx, auth, auth.userId);
  if (!role || !files?.dataSourceId) return err({ code: "file_not_found" as const });
  if (!canManageLibrary({ role })) return err({ code: "forbidden" as const });
  return ok({ id: files.id, dataSourceId: files.dataSourceId });
}
