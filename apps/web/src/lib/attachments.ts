/**
 * #709: what a file sent with a message may be, checked before it is sent so the person learns it at once. The API
 * checks it again, with the same words.
 */
const MAX_BYTES = 10 * 1024 * 1024;
const TYPES = new Set([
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
export const ATTACHMENT_ACCEPT = [...TYPES].map((type) => `.${type}`).join(",");

/** Why this file cannot go with a message, or null when it can. */
export function attachmentProblem(file: File): string | null {
  if (file.size > MAX_BYTES) return "Send a file of at most 10 MB.";
  const extension = /\.([^.]+)$/.exec(file.name)?.[1]?.toLowerCase();
  if (extension === undefined || !TYPES.has(extension)) {
    return "Send an image, a PDF, a text, Markdown or CSV file, or a Word, PowerPoint or Excel document.";
  }
  return null;
}
