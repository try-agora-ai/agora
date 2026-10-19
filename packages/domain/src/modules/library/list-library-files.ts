import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import type { LibraryFile } from "../../ports/library-sources.ts";
import { findActiveRole } from "../identity/index.ts";
import { canManageLibrary } from "../policy/index.ts";
import { findFilesConnection } from "./connections.repo.ts";

/** The files of the Library, the newest first, each with where its text stands (#246). */
export async function listLibraryFiles(
  deps: Pick<Deps, "db" | "librarySources">,
  auth: AuthContext,
): Promise<Result<LibraryFile[], { code: "forbidden" }>> {
  const role = await findActiveRole(deps.db, auth, auth.userId);
  if (role === null || !canManageLibrary({ role })) return err({ code: "forbidden" });
  const connection = await findFilesConnection(deps.db, auth);
  if (!connection) return ok([]);
  return ok(await deps.librarySources.listFiles(auth.workspaceId, connection.id));
}
