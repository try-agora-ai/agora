import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import type { LibraryFile, LibraryFileKind } from "../../ports/library-sources.ts";
import { findActiveRole } from "../identity/index.ts";
import { canManageLibrary } from "../policy/index.ts";
import { findFilesConnection } from "./connections.repo.ts";
import { ensureFilesConnection } from "./files-connection.ts";

type UploadError = { code: "forbidden" } | { code: "file_too_large" } | { code: "file_type_not_supported" };

// The type of a file is told by its name: the browser's content type varies by system for the same file.
const EXTENSIONS: Record<string, LibraryFileKind> = { md: "md", markdown: "md", txt: "txt" };

function kindOf(name: string, accepted: LibraryFileKind[]): LibraryFileKind | undefined {
  const extension = /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase();
  const kind = extension === undefined ? undefined : EXTENSIONS[extension];
  return kind !== undefined && accepted.includes(kind) ? kind : undefined;
}

function isUtf8Text(content: Uint8Array): boolean {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(content);
    return true;
  } catch {
    return false;
  }
}

/**
 * An Owner sends a file to the Library (#246): its size and type are checked here, before anything reaches the
 * Connectors, which store it and put its text on the queue to the Core's data source of the files.
 */
export async function uploadLibraryFile(
  deps: Pick<Deps, "db" | "clock" | "logger" | "libraryIndex" | "librarySources" | "libraryUpload">,
  auth: AuthContext,
  input: { name: string; content: Uint8Array<ArrayBuffer> },
): Promise<Result<LibraryFile, UploadError>> {
  // A person who cannot send learns it before the file is looked at.
  if (!canManageLibrary(auth)) return err({ code: "forbidden" });
  if (input.content.byteLength > deps.libraryUpload.maxBytes) return err({ code: "file_too_large" });
  const kind = kindOf(input.name, deps.libraryUpload.kinds);
  if (kind === undefined || !isUtf8Text(input.content)) return err({ code: "file_type_not_supported" });

  const connection = await ensureFilesConnection(deps, auth);
  if (!connection.ok) return connection;
  const file = await deps.librarySources.storeFile({
    workspaceId: auth.workspaceId,
    connectionId: connection.value.id,
    dataSourceId: connection.value.dataSourceId,
    name: input.name,
    kind,
    content: input.content,
  });
  // ADR-0014: ids, size and type; the name and the text of the file stay out.
  deps.logger.info("library file sent", {
    workspaceId: toPublicId("workspace", auth.workspaceId),
    connectionId: toPublicId("connection", connection.value.id),
    fileId: toPublicId("file", file.id),
    actorId: toPublicId("user", auth.userId),
    sizeBytes: file.sizeBytes,
    kind,
  });
  return ok(file);
}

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
