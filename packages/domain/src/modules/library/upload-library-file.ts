import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import type { LibraryFileKind } from "../../ports/library-sources.ts";
import { canManageLibrary } from "../policy/index.ts";
import { ensureFilesConnection } from "./files-connection.ts";
import { type LibraryFileView, withUploaders } from "./list-library-files.ts";

type FileRefusal = { code: "file_too_large" } | { code: "file_type_not_supported" };
/** ADR-0159 (#1350): the file would take the workspace past its plan's limit of files kept. */
export type StorageRefusal = { code: "storage_limit_reached" };
type UploadError = { code: "forbidden" } | FileRefusal | StorageRefusal;

// The type of a file is told by its name: the browser's content type varies by system for the same file. Images, audio
// and code are not among them (epic #2, D2).
const EXTENSIONS: Record<string, LibraryFileKind> = {
  md: "md",
  markdown: "md",
  txt: "txt",
  pdf: "pdf",
  docx: "docx",
  pptx: "pptx",
  csv: "csv",
};

/** The types read as text, which must be UTF-8; the Core reads the others from their bytes (#249). */
const TEXT_KINDS: ReadonlySet<LibraryFileKind> = new Set(["md", "txt", "csv"]);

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

/** The kind of a file the Library takes, by its size, its name and, for text, its encoding (#246). */
export function acceptedKind(
  deps: Pick<Deps, "libraryUpload">,
  input: { name: string; content: Uint8Array },
): Result<LibraryFileKind, FileRefusal> {
  if (input.content.byteLength > deps.libraryUpload.maxBytes) return err({ code: "file_too_large" });
  const kind = kindOf(input.name, deps.libraryUpload.kinds);
  if (kind === undefined || (TEXT_KINDS.has(kind) && !isUtf8Text(input.content))) {
    return err({ code: "file_type_not_supported" });
  }
  return ok(kind);
}

/**
 * An Owner sends a file to the Library (#246): its size and type are checked here, before anything reaches the
 * Connectors, which store it and put its text on the queue to the Core's data source of the files.
 */
export async function uploadLibraryFile(
  deps: Pick<Deps, "db" | "clock" | "logger" | "libraryIndex" | "librarySources" | "libraryUpload">,
  auth: AuthContext,
  input: {
    name: string;
    content: Uint8Array<ArrayBuffer>;
    /**
     * ADR-0159 (#1350): whether the workspace's plan keeps `bytes` more of files; handed in by the billing module, which
     * imports this module's tables and is not imported back.
     */
    allowsStorage?: (bytes: number) => Promise<boolean>;
  },
): Promise<Result<LibraryFileView, UploadError>> {
  // A person who cannot send learns it before the file is looked at.
  if (!canManageLibrary(auth)) return err({ code: "forbidden" });
  const accepted = acceptedKind(deps, input);
  if (!accepted.ok) return accepted;
  const kind = accepted.value;
  if (input.allowsStorage !== undefined && !(await input.allowsStorage(input.content.byteLength))) {
    return err({ code: "storage_limit_reached" });
  }

  const connection = await ensureFilesConnection(deps, auth);
  if (!connection.ok) return connection;
  const file = await deps.librarySources.storeFile({
    workspaceId: auth.workspaceId,
    connectionId: connection.value.id,
    dataSourceId: connection.value.dataSourceId,
    name: input.name,
    kind,
    content: input.content,
    uploadedBy: auth.userId,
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
  const [view] = await withUploaders(deps, auth, [file]);
  if (!view) throw new Error("The file sent is missing from its own view");
  return ok(view);
}
