import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { holdActiveRole } from "../identity/index.ts";
import { canManageLibrary } from "../policy/index.ts";
import { insertRemovalEntry } from "../rooms/index.ts";
import { findFilesConnection } from "./connections.repo.ts";
import { logRemoval, type SourceInUse, takeOutOfCollections } from "./source-removal.ts";

type RemoveFileError =
  | { code: "file_not_found" }
  | { code: "forbidden" }
  | SourceInUse
  | { code: "source_unavailable" };

/**
 * #316: an Owner removes a file sent to the Library. In a transaction under the workspace's row (ADR-0026) and the
 * Collections it feeds: unless a Collection linked to a Room chose it, alone or with every file, the items that chose
 * it are marked removed. Then the Connectors take it out of the Core, with a version (#288), and out of the list; and
 * the log of audit gets the removal once. Repeating it is safe: the Connectors answer a file removed before as done,
 * and the entry is written once.
 */
export async function removeLibraryFile(
  deps: Pick<Deps, "db" | "clock" | "logger" | "librarySources">,
  auth: AuthContext,
  fileId: string,
): Promise<Result<void, RemoveFileError>> {
  const now = deps.clock.now();
  const files = await findFilesConnection(deps.db, auth);
  const checked = await deps.db.transaction(async (tx) => {
    const role = await holdActiveRole(tx, auth, auth.userId);
    if (!role || !files?.dataSourceId) return err({ code: "file_not_found" as const });
    if (!canManageLibrary({ role })) return err({ code: "forbidden" as const });
    // The file's document and node in the Core carry its public id (ADR-0046).
    return takeOutOfCollections(
      tx,
      auth,
      { dataSourceId: files.dataSourceId, nodeId: toPublicId("file", fileId) },
      now,
    );
  });
  if (!checked.ok) {
    logRemoval(deps, auth, { fileId }, checked.error.code === "file_not_found" ? "not_found" : checked.error.code);
    return checked;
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
