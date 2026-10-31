import type { AttachmentKind } from "@agora/contracts";

// #709: the files sent with a message of a Room, kept by the Connectors as they were sent (ADR-0044) and never sent to
// the Core. Each one belongs to one Room of one workspace.

/** An attachment as the Connectors keep it; its name never goes to a log. */
export type MessageAttachment = {
  id: string;
  name: string;
  kind: AttachmentKind;
  sizeBytes: number;
  /** The user who sent it. */
  uploadedBy: string;
};

export type MessageAttachments = {
  storeAttachment(input: {
    workspaceId: string;
    roomId: string;
    name: string;
    kind: AttachmentKind;
    content: Uint8Array<ArrayBuffer>;
    uploadedBy: string;
  }): Promise<MessageAttachment>;
  /** The attachments of the Room among `ids`, in no order; an id of another Room or workspace is not among them. */
  findAttachments(workspaceId: string, roomId: string, ids: string[]): Promise<MessageAttachment[]>;
  /** An address that downloads the attachment for a few minutes; undefined when the Room has no such attachment. */
  attachmentUrl(workspaceId: string, roomId: string, id: string): Promise<string | undefined>;
};
