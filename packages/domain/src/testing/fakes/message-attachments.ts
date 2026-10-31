import { uuidv7 } from "../../platform/ids.ts";
import type { MessageAttachment, MessageAttachments } from "../../ports/message-attachments.ts";

type Kept = MessageAttachment & { roomId: string };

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
    this.kept.set(attachment.id, { ...attachment, roomId: input.roomId });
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

  private inRoom(roomId: string, id: string): Kept | undefined {
    const kept = this.kept.get(id);
    return kept?.roomId === roomId ? kept : undefined;
  }
}
