import { z } from "zod";

/**
 * #709: the types of an attachment of a message, told by the file's name: images, and the documents an agent can read
 * (founder's decision on #709). The Library's types are another list (`connectors.ts`).
 */
export const AttachmentKind = z.enum(["png", "jpg", "gif", "webp", "pdf", "txt", "md", "csv", "docx", "pptx", "xlsx"]);
export type AttachmentKind = z.infer<typeof AttachmentKind>;
