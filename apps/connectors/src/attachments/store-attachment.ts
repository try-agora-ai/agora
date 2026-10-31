import type { AttachmentKind } from "@agora/contracts";
import { uuidv7 } from "@agora/domain/ids";
import type { Deps } from "../deps.ts";
import { type AttachmentRow, findAttachments, insertAttachment } from "./attachments.repo.ts";

// #709: a file sent with a message of a Room. The API checked who sends it and what it is; the Connectors keep it as it
// was sent. It never goes to the Core, so it is not in the Library's search.

const CONTENT_TYPES: Record<AttachmentKind, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  pdf: "application/pdf",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

/**
 * #709 review: the attachment downloads as a file under the name it was sent with, never shown in place;
 * `filename*` escaped as RFC 5987 asks (`encodeURIComponent` leaves `'()*`, which it does not allow).
 */
const dispositionOf = (name: string) =>
  `attachment; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)}`;

/** How long the address of an attachment lasts: as for a file of the Library (#250). */
const URL_LIFETIME_SECONDS = 300;

export async function storeAttachment(
  deps: Pick<Deps, "db" | "blobs" | "clock">,
  input: {
    workspaceId: string;
    roomId: string;
    name: string;
    kind: AttachmentKind;
    bytes: Uint8Array;
    uploadedBy: string;
  },
): Promise<AttachmentRow> {
  const now = deps.clock.now();
  const id = uuidv7(now);
  const blobKey = `attachments/${input.workspaceId}/${id}`;
  await deps.blobs.put(blobKey, input.bytes, CONTENT_TYPES[input.kind]);
  const row = {
    id,
    workspaceId: input.workspaceId,
    roomId: input.roomId,
    name: input.name,
    kind: input.kind,
    sizeBytes: input.bytes.byteLength,
    blobKey,
    uploadedBy: input.uploadedBy,
    createdAt: now,
  };
  await insertAttachment(deps.db, row);
  return row;
}

/** An address that downloads the attachment of the Room as it was sent, for a few minutes; none for an unknown one. */
export async function attachmentUrl(
  deps: Pick<Deps, "db" | "blobs" | "clock">,
  input: { workspaceId: string; roomId: string; id: string },
): Promise<{ url: string; expiresAt: Date } | undefined> {
  const [found] = await findAttachments(deps.db, { ...input, ids: [input.id] });
  if (found === undefined) return undefined;
  const now = deps.clock.now();
  const url = await deps.blobs.temporaryUrl(found.blobKey, {
    now,
    expiresInSeconds: URL_LIFETIME_SECONDS,
    response: { disposition: dispositionOf(found.name), contentType: CONTENT_TYPES[found.kind] },
  });
  return { url, expiresAt: new Date(now.getTime() + URL_LIFETIME_SECONDS * 1000) };
}
