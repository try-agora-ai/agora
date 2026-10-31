import { z } from "zod";

/**
 * #709: the types of an attachment of a message, told by the file's name: images, and the documents an agent can read
 * (founder's decision on #709). The Library's types are another list (`connectors.ts`).
 */
export const AttachmentKind = z.enum(["png", "jpg", "gif", "webp", "pdf", "txt", "md", "csv", "docx", "pptx", "xlsx"]);
export type AttachmentKind = z.infer<typeof AttachmentKind>;

/** #709: the files of a message as the Room's log keeps them in its payload, with bare ids (ADR-0013). */
export const StoredAttachmentRefs = z.array(
  z.strictObject({ id: z.string(), name: z.string(), kind: AttachmentKind, sizeBytes: z.number().int().min(0) }),
);
