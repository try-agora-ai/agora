import type { AttachmentKind } from "@agora/contracts";
import type { Deps } from "../deps.ts";
import { type FileKind, fileText } from "../text/file-text.ts";
import { findAttachments } from "./attachments.repo.ts";

// #709 (c2b): what an agent's run reads of an attachment of the message that called it, at the time of the run. The
// text and the image go to the run only: never to a log line.

type ImageMediaType = "image/png" | "image/jpeg" | "image/gif" | "image/webp";

export type AttachmentContent =
  | { kind: "text"; text: string; cut: boolean }
  | { kind: "image"; mediaType: ImageMediaType; data: Uint8Array }
  | { kind: "unreadable"; reason: "unsupported_type" | "not_text" | "no_extractable_text" | "file_unreadable" }
  /** The Core could not be asked now: the route answers 503, and the run reads the file as not available now. */
  | { kind: "unavailable" };

const IMAGES = new Map<AttachmentKind, ImageMediaType>([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
]);

/** The types whose text the Library reads, the same here; a spreadsheet's is not read by the Core (#249). */
const TEXTS = new Set<AttachmentKind>(["md", "txt", "csv", "pdf", "docx", "pptx"]);
const isText = (kind: AttachmentKind): kind is FileKind => TEXTS.has(kind);

/** The content of the attachment of the Room, or undefined when the Room has no such attachment. */
export async function readAttachmentContent(
  deps: Pick<Deps, "db" | "blobs" | "core" | "logger">,
  input: { workspaceId: string; roomId: string; id: string },
): Promise<AttachmentContent | undefined> {
  const [found] = await findAttachments(deps.db, { ...input, ids: [input.id] });
  if (found === undefined) return undefined;
  const bytes = await deps.blobs.bytes(found.blobKey);
  // The row is written after its object, and neither is removed; a lost object is a file the run cannot read.
  if (bytes === undefined) return { kind: "unreadable", reason: "file_unreadable" };
  const mediaType = IMAGES.get(found.kind);
  if (mediaType !== undefined) return { kind: "image", mediaType, data: bytes };
  if (!isText(found.kind)) return { kind: "unreadable", reason: "unsupported_type" };
  const text = await fileText(deps, { workspaceId: input.workspaceId, kind: found.kind, bytes });
  if (text.ok) {
    const sections = text.sections.map((section) => [section.prefix, section.content].filter(Boolean).join("\n"));
    return { kind: "text", text: sections.join("\n\n"), cut: text.cut };
  }
  if (text.code === "core_unavailable") return { kind: "unavailable" };
  return { kind: "unreadable", reason: text.code };
}
