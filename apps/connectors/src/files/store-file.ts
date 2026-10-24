import { toPublicId } from "@agora/contracts";
import { uuidv7 } from "@agora/domain/ids";
import type { Deps } from "../deps.ts";
import { fileText } from "../text/file-text.ts";
import { enqueueUpsert } from "../upserts/upserts.ts";
import { insertFailedFile, insertFile } from "./files.repo.ts";
import type { FileView } from "./list-files.ts";

// #246: the files an Owner sends to the Library. The API checked who sends and what; the Connectors keep the file,
// record it, and put its text on the upsert queue to the Core.

type FileKind = FileView["kind"];

const CONTENT_TYPES: Record<FileKind, string> = {
  md: "text/markdown; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  csv: "text/csv; charset=utf-8",
};

type StoreFileInput = {
  /** Bare ids (ADR-0013), but the data source keeps the Core's prefix: the upsert request carries it as it is. */
  workspaceId: string;
  connectionId: string;
  dataSourceId: string;
  name: string;
  kind: FileKind;
  bytes: Uint8Array;
  /** #298: the API's user who sent the file, bare. */
  uploadedBy: string;
};

/**
 * Stores the file, records it and puts it on the queue, its row and its upsert's in one transaction. A text file that
 * is not UTF-8 is refused before anything is written, and so is any file while the Core cannot read it. A file the
 * Core read without text, or found broken, is stored and recorded failed with the reason, without an upsert (#249).
 */
export async function storeFile(
  deps: Deps,
  input: StoreFileInput,
): Promise<{ ok: true; value: FileView } | { ok: false; error: { code: "not_text" | "core_unavailable" } }> {
  const text = await fileText(deps, input);
  if (!text.ok && (text.code === "not_text" || text.code === "core_unavailable")) {
    return { ok: false, error: { code: text.code } };
  }

  const now = deps.clock.now();
  const fileId = uuidv7(now);
  const documentId = toPublicId("file", fileId);
  const blobKey = `files/${input.workspaceId}/${fileId}`;
  // The file is kept as it was sent; only the text that goes to the Core is cut.
  await deps.blobs.put(blobKey, input.bytes, CONTENT_TYPES[input.kind]);
  const row = {
    id: fileId,
    workspaceId: input.workspaceId,
    connectionId: input.connectionId,
    dataSourceId: input.dataSourceId.slice("datasource_".length),
    name: input.name,
    kind: input.kind,
    sizeBytes: input.bytes.byteLength,
    blobKey,
    uploadedBy: input.uploadedBy,
    createdAt: now,
  };
  const view = {
    id: fileId,
    name: input.name,
    kind: input.kind,
    sizeBytes: input.bytes.byteLength,
    textBytes: null,
    uploadedBy: input.uploadedBy,
    createdAt: now,
  };
  if (!text.ok) {
    await insertFailedFile(deps.db, { ...row, textCut: false, extractionFailureCode: text.code });
    return { ok: true, value: { ...view, status: "failed", failureCode: text.code } };
  }
  await enqueueUpsert(
    deps,
    {
      workspace_id: toPublicId("workspace", input.workspaceId),
      data_source_id: input.dataSourceId,
      document_id: documentId,
      kind: "file",
      title: input.name,
      // A file sits at the root of its data source: it descends only from itself.
      parents: [documentId],
      sections: text.sections,
      updated_at_ms: now.getTime(),
    },
    { alongside: (tx, upsertId) => insertFile(tx, { ...row, upsertId, textCut: text.cut }) },
  );
  return { ok: true, value: { ...view, status: "queued", failureCode: null } };
}
