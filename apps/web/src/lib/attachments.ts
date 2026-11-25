/**
 * #709: what a file sent with a message may be, checked before it is sent so the person learns it at once. The API
 * checks it again, with the same words.
 */
const MAX_BYTES = 10 * 1024 * 1024;
// The type is told by the name's last extension, in any case, as the API tells it.
const TYPES = new Set<string | undefined>([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "pdf",
  "txt",
  "md",
  "markdown",
  "csv",
  "docx",
  "pptx",
  "xlsx",
]);

export const MAX_ATTACHMENTS = 5;

/** What the file chooser offers. */
export const ATTACHMENT_ACCEPT = ".png,.jpg,.jpeg,.gif,.webp,.pdf,.txt,.md,.markdown,.csv,.docx,.pptx,.xlsx";

// #1297: the types the composer shows as a thumbnail, the images the message shows as one too (attachment-card.tsx).
const IMAGES = new Set<string | undefined>(["png", "jpg", "jpeg", "gif", "webp"]);

/** #1297: whether the file, told by its name as the API tells it, is an image the composer shows as a thumbnail. */
export function isImageFile(name: string): boolean {
  return IMAGES.has(/\.([^.]+)$/.exec(name.toLowerCase())?.[1]);
}

/** Why this file cannot go with a message, or null when it can. */
export function attachmentProblem(file: File): string | null {
  if (file.size > MAX_BYTES) return "Send a file of at most 10 MB.";
  // The API's limit on a file's name.
  if (file.name.length > 255) return "Use a file name of at most 255 characters.";
  if (!TYPES.has(/\.([^.]+)$/.exec(file.name.toLowerCase())?.[1])) {
    return "Send an image, a PDF, a text, Markdown or CSV file, or a Word, PowerPoint or Excel document.";
  }
  return null;
}

/** #1380: the kinds of file the composer's card draws an icon for; `other` is the generic one. */
export type FileType = "image" | "document" | "spreadsheet" | "presentation" | "pdf" | "code" | "other";

// Told by the name's last extension, as the API tells a file's type. Code is not taken today; its icon is there for
// when it is, and for files given back.
const TYPES_BY_EXTENSION = new Map<string | undefined, FileType>([
  ["png", "image"],
  ["jpg", "image"],
  ["jpeg", "image"],
  ["gif", "image"],
  ["webp", "image"],
  ["docx", "document"],
  ["txt", "document"],
  ["md", "document"],
  ["markdown", "document"],
  ["csv", "spreadsheet"],
  ["xlsx", "spreadsheet"],
  ["pptx", "presentation"],
  ["pdf", "pdf"],
  ["js", "code"],
  ["jsx", "code"],
  ["ts", "code"],
  ["tsx", "code"],
  ["json", "code"],
  ["py", "code"],
  ["html", "code"],
  ["css", "code"],
  ["sql", "code"],
]);

export function fileTypeOf(name: string): FileType {
  return TYPES_BY_EXTENSION.get(/\.([^.]+)$/.exec(name.toLowerCase())?.[1]) ?? "other";
}
