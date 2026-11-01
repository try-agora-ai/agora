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

/**
 * #709 (c2b): what an agent's run reads of an attachment: its text (cut at the Connectors' ceiling, `cut`), the image in
 * base64 for the runtime, or why it cannot be read; `unavailable` when the Connectors or the Core could not be asked.
 * Never logged.
 */
export type AttachmentContent =
  | { kind: "text"; text: string; cut: boolean }
  | { kind: "image"; mediaType: "image/png" | "image/jpeg" | "image/gif" | "image/webp"; data: string }
  | {
      kind: "unreadable";
      reason: "unsupported_type" | "not_text" | "no_extractable_text" | "file_unreadable" | "unavailable";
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
  /** #709 (c2b): the content of the attachment for a run; undefined when the Room has no such attachment. */
  attachmentContent(workspaceId: string, roomId: string, id: string): Promise<AttachmentContent | undefined>;
};
