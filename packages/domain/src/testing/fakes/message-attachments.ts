import { uuidv7 } from "../../platform/ids.ts";
import type { AttachmentContent, MessageAttachment, MessageAttachments } from "../../ports/message-attachments.ts";

type Kept = MessageAttachment & { roomId: string; content: AttachmentContent };

const IMAGES = new Map<string, "image/png" | "image/jpeg" | "image/gif" | "image/webp">([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
]);

/**
 * #709 (c2b): what the Connectors would read of a file, without the Core: an image as itself, a spreadsheet as not read,
 * any other file's bytes as its text.
 */
function contentOf(kind: MessageAttachment["kind"], content: Uint8Array): AttachmentContent {
  if (kind === "xlsx") return { kind: "unreadable", reason: "unsupported_type" };
  const mediaType = IMAGES.get(kind);
  if (mediaType) return { kind: "image", mediaType, data: Buffer.from(content).toString("base64") };
  return { kind: "text", text: new TextDecoder().decode(content), cut: false };
}

/**
 * #709: the Connectors' attachments in memory, by id. Each belongs to one Room; a Room's id is unique across the
 * workspaces, so the Room alone tells whose it is here. The Connectors check the workspace too.
 */
export class FakeMessageAttachments implements MessageAttachments {
  private readonly kept = new Map<string, Kept>();

  async storeAttachment(input: Parameters<MessageAttachments["storeAttachment"]>[0]): Promise<MessageAttachment> {
    const attachment = {
      id: uuidv7(new Date()),
      name: input.name,
      kind: input.kind,
      sizeBytes: input.content.byteLength,
      uploadedBy: input.uploadedBy,
    };
    this.kept.set(attachment.id, {
      ...attachment,
      roomId: input.roomId,
      content: contentOf(input.kind, input.content),
    });
    return attachment;
  }

  async findAttachments(_workspaceId: string, roomId: string, ids: string[]): Promise<MessageAttachment[]> {
    return ids.flatMap((id) => {
      const kept = this.inRoom(roomId, id);
      return kept
        ? [{ id, name: kept.name, kind: kept.kind, sizeBytes: kept.sizeBytes, uploadedBy: kept.uploadedBy }]
        : [];
    });
  }

  async attachmentUrl(_workspaceId: string, roomId: string, id: string): Promise<string | undefined> {
    return this.inRoom(roomId, id) ? `http://blobs.test/attachments/${id}` : undefined;
  }

  /** The ids whose content a run read, in order. */
  readonly contentsRead: string[] = [];

  async attachmentContent(_workspaceId: string, roomId: string, id: string): Promise<AttachmentContent | undefined> {
    const kept = this.inRoom(roomId, id);
    if (kept) this.contentsRead.push(id);
    return kept?.content;
  }

  /** What the Connectors answer for `id` from now on: a cut text, a file they could not read now. */
  willRead(id: string, content: AttachmentContent): void {
    const kept = this.kept.get(id);
    if (!kept) throw new Error("FakeMessageAttachments: no such attachment");
    this.kept.set(id, { ...kept, content });
  }

  private inRoom(roomId: string, id: string): Kept | undefined {
    const kept = this.kept.get(id);
    return kept?.roomId === roomId ? kept : undefined;
  }
}
