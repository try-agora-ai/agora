import { toPublicId } from "@agora/contracts";
import { uuidv7 } from "@agora/domain/ids";
import type { Deps } from "../deps.ts";
import { enqueueUpsert } from "../upserts/upserts.ts";
import { findFilesOfConnection, insertFile } from "./files.repo.ts";
import { sectionsOf } from "./sections.ts";

// #246: the files an Owner sends to the Library. The API checked who sends and what; the Connectors keep the file,
// record it, and put its text on the upsert queue to the Core.

type FileKind = "md" | "txt";

const CONTENT_TYPES: Record<FileKind, string> = {
  md: "text/markdown; charset=utf-8",
  txt: "text/plain; charset=utf-8",
};

/** What the Connectors know of a file: never its text. */
export type FileView = {
  id: string;
  name: string;
  kind: FileKind;
  sizeBytes: number;
  status: "queued" | "indexed" | "truncated" | "failed";
  textBytes: number | null;
  failureCode: string | null;
  createdAt: Date;
};

type StoreFileInput = {
  /** Bare ids (ADR-0013), but the data source keeps the Core's prefix: the upsert request carries it as it is. */
  workspaceId: string;
  connectionId: string;
  dataSourceId: string;
  name: string;
  kind: FileKind;
  bytes: Uint8Array;
};

/**
 * Stores the file, records it and puts it on the queue, its row and its upsert's in one transaction. A file that is
 * not UTF-8 text is refused before anything is written.
 */
export async function storeFile(
  deps: Deps,
  input: StoreFileInput,
): Promise<{ ok: true; value: FileView } | { ok: false; error: { code: "not_text" } }> {
  const text = decodeText(input.bytes);
  if (text === undefined) return { ok: false, error: { code: "not_text" } };

  const now = deps.clock.now();
  const fileId = uuidv7(now);
  const documentId = toPublicId("file", fileId);
  const blobKey = `files/${input.workspaceId}/${fileId}`;
  await deps.blobs.put(blobKey, text, CONTENT_TYPES[input.kind]);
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
      sections: sectionsOf(input.kind, text),
      updated_at_ms: now.getTime(),
    },
    (tx, upsertId) =>
      insertFile(tx, {
        id: fileId,
        workspaceId: input.workspaceId,
        connectionId: input.connectionId,
        dataSourceId: input.dataSourceId.slice("datasource_".length),
        name: input.name,
        kind: input.kind,
        sizeBytes: input.bytes.byteLength,
        blobKey,
        upsertId,
        createdAt: now,
      }),
  );
  return {
    ok: true,
    value: {
      id: fileId,
      name: input.name,
      kind: input.kind,
      sizeBytes: input.bytes.byteLength,
      status: "queued",
      textBytes: null,
      failureCode: null,
      createdAt: now,
    },
  };
}

/** The files of a Connection, in its workspace only, with the state of each one's trip to the Core. */
export async function listFiles(
  deps: Pick<Deps, "db">,
  input: { workspaceId: string; connectionId: string },
): Promise<FileView[]> {
  return findFilesOfConnection(deps.db, input.workspaceId, input.connectionId);
}

function decodeText(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}
