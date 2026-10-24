import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import type { LibraryFile } from "../../ports/library-sources.ts";
import { findActiveRole, findPeopleNamesEverInWorkspace } from "../identity/index.ts";
import { canManageLibrary } from "../policy/index.ts";
import { findFilesConnection } from "./connections.repo.ts";

/** A person of the workspace, by id, and their name; null when they are not known in it. */
type PersonRef = { id: string; name: string | null };

/** A file of the Library and who sent it (#298): null for a file sent before the Connectors kept it. */
export type LibraryFileView = Omit<LibraryFile, "uploadedBy"> & { uploadedBy: PersonRef | null };

/**
 * The files of the Library and who connected Files (#298): the person who sent the first file, and when; null while
 * none was sent.
 */
type LibraryFiles = { files: LibraryFileView[]; connectedBy: PersonRef | null; connectedAt: Date | null };

/**
 * The files with the name of who sent each, as the workspace knows them: who sent a file stays known after leaving it
 * (ADR-0024), and an id the workspace never had is no one.
 */
export async function withUploaders(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  files: LibraryFile[],
): Promise<LibraryFileView[]> {
  const ids = [...new Set(files.flatMap((file) => (file.uploadedBy === null ? [] : [file.uploadedBy])))];
  const names = await findPeopleNamesEverInWorkspace(deps.db, auth, ids);
  return files.map((file) => ({
    ...file,
    uploadedBy: file.uploadedBy === null ? null : { id: file.uploadedBy, name: names.get(file.uploadedBy) ?? null },
  }));
}

/** The files of the Library, the newest first, each with where its text stands (#246) and who sent it (#298). */
export async function listLibraryFiles(
  deps: Pick<Deps, "db" | "librarySources">,
  auth: AuthContext,
): Promise<Result<LibraryFiles, { code: "forbidden" }>> {
  const role = await findActiveRole(deps.db, auth, auth.userId);
  if (role === null || !canManageLibrary({ role })) return err({ code: "forbidden" });
  const connection = await findFilesConnection(deps.db, auth);
  if (!connection) return ok({ files: [], connectedBy: null, connectedAt: null });
  const files = await withUploaders(deps, auth, await deps.librarySources.listFiles(auth.workspaceId, connection.id));
  // The newest first: the first file sent is the last.
  const first = files.at(-1);
  return ok({ files, connectedBy: first?.uploadedBy ?? null, connectedAt: first?.createdAt ?? null });
}
