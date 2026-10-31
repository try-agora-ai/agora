import { uuidv7 } from "../../platform/ids.ts";
import type { MessageAttachment, MessageAttachments } from "../../ports/message-attachments.ts";

type Kept = MessageAttachment & { workspaceId: string; roomId: string; content: Uint8Array };

/** #709: the Connectors' attachments in memory. Each belongs to one Room of one workspace, as in the Connectors. */
export class FakeMessageAttachments implements MessageAttachments {
  private readonly kept: Kept[] = [];

  async storeAttachment(input: Parameters<MessageAttachments["storeAttachment"]>[0]): Promise<MessageAttachment> {
    const attachment = {
      id: uuidv7(new Date()),
      name: input.name,
      kind: input.kind,
      sizeBytes: input.content.byteLength,
      uploadedBy: input.uploadedBy,
    };
    this.kept.push({ ...attachment, workspaceId: input.workspaceId, roomId: input.roomId, content: input.content });
    return attachment;
  }

  async findAttachments(workspaceId: string, roomId: string, ids: string[]): Promise<MessageAttachment[]> {
    return this.of(workspaceId, roomId)
      .filter((kept) => ids.includes(kept.id))
      .map(({ id, name, kind, sizeBytes, uploadedBy }) => ({ id, name, kind, sizeBytes, uploadedBy }));
  }

  async attachmentUrl(workspaceId: string, roomId: string, id: string): Promise<string | undefined> {
    return this.of(workspaceId, roomId).some((kept) => kept.id === id)
      ? `http://blobs.test/attachments/${id}`
      : undefined;
  }

  private of(workspaceId: string, roomId: string): Kept[] {
    return this.kept.filter((kept) => kept.workspaceId === workspaceId && kept.roomId === roomId);
  }
}
