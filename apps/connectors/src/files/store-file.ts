import { toPublicId } from "@agora/contracts";
import { uuidv7 } from "@agora/domain/ids";
import type { Deps } from "../deps.ts";
import { enqueueUpsert } from "../upserts/upserts.ts";
import { insertFile } from "./files.repo.ts";
import type { FileView } from "./list-files.ts";
import { sectionsOf } from "./sections.ts";

// #246: the files an Owner sends to the Library. The API checked who sends and what; the Connectors keep the file,
// record it, and put its text on the upsert queue to the Core.

type FileKind = FileView["kind"];

const CONTENT_TYPES: Record<FileKind, string> = {
  md: "text/markdown; charset=utf-8",
  txt: "text/plain; charset=utf-8",
};

/**
 * The ceiling of a file's text, in UTF-8 bytes: about 2 MB of extracted text per document (D2 of epic #2), the Core's
 * own default (ADR-0042). It is also what keeps the upsert under the Core's 64 MiB body: JSON escapes a byte of text
 * into at most six (`\u0001`), so 12 MB at worst, where the 50 MB the API takes could grow past it.
 */
const MAX_TEXT_BYTES = 2_000_000;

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
  const whole = decodeText(input.bytes);
  if (whole === undefined) return { ok: false, error: { code: "not_text" } };
  const textCut = input.bytes.byteLength > MAX_TEXT_BYTES;
  const text = textCut ? decodeText(input.bytes.subarray(0, utf8Boundary(input.bytes, MAX_TEXT_BYTES))) : whole;
  if (text === undefined) throw new Error("A cut at a character's boundary is not UTF-8");

  const now = deps.clock.now();
  const fileId = uuidv7(now);
  const documentId = toPublicId("file", fileId);
  const blobKey = `files/${input.workspaceId}/${fileId}`;
  // The file is kept as it was sent; only the text that goes to the Core is cut.
  await deps.blobs.put(blobKey, whole, CONTENT_TYPES[input.kind]);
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
        textCut,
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

/** The end of the longest prefix of at most `max` bytes that does not split a character. */
function utf8Boundary(bytes: Uint8Array, max: number): number {
  let end = max;
  // A continuation byte (10xxxxxx) belongs to the character that started before it.
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--;
  return end;
}

function decodeText(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}
