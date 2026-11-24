import type { LibraryFileResponse } from "@agora/contracts";
import { sizeText } from "./connections.ts";
import { formatDate } from "./date-format.ts";

// The epic's limit for a file (#2, D2), which the API also holds (LIBRARY_UPLOAD_MAX_BYTES): the screen refuses before
// sending, so 64 MB do not travel to be refused.
const MAX_FILE_BYTES = 50 * 1024 * 1024;

// The types the Library takes, by the name's extension as the API reads them (upload-library-file.ts).
const EXTENSIONS = ["pdf", "docx", "pptx", "txt", "md", "markdown", "csv"];
export const ACCEPT = EXTENSIONS.map((extension) => `.${extension}`).join(",");
export const TYPES_TEXT = "PDF, DOCX, PPTX, TXT, MD or CSV";

const IMAGES = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "heic", "bmp", "tiff"]);

const extensionOf = (name: string) => /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase();

/** #298: a name of a picture, which the Library does not take, by its extension. */
export const isImageName = (name: string) => {
  const extension = extensionOf(name);
  return extension !== undefined && IMAGES.has(extension);
};

/** Why the screen does not send `file`, as the design says it (Over 50 MB, Unsupported type); `null` to send it. */
export function refusalOf(file: File): string | null {
  const extension = extensionOf(file.name);
  if (extension === undefined || !EXTENSIONS.includes(extension)) {
    const why = isImageName(file.name) ? "images aren't supported" : "its type isn't supported";
    return `${file.name} wasn't uploaded: ${why}. Upload ${TYPES_TEXT} files.`;
  }
  if (file.size > MAX_FILE_BYTES) {
    return `${file.name} is ${sizeText(file.size)}, so it wasn't uploaded. Files can be up to 50 MB.`;
  }
  return null;
}

/** "just now", "today", "yesterday" or "on Oct 3": when a file was uploaded. */
export function uploadedText(at: Date, now: Date): string {
  if (now.getTime() - at.getTime() < 60_000) return "just now";
  const dayOf = (day: Date) => new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  if (dayOf(at) === dayOf(now)) return "today";
  if (dayOf(at) === dayOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) return "yesterday";
  return `on ${formatDate(at, now)}`;
}

/** "Uploaded by Ana Lima ", or "Uploaded " for a file whose sender was not kept (#298): what comes before when. */
export const uploadedByText = (by: { name: string | null } | null) =>
  by === null ? "Uploaded " : `Uploaded by ${by.name ?? "a former member"} `;

/** Why a file failed, from its code (never a message). */
export function failureTextOf(file: LibraryFileResponse): string {
  switch (file.failureCode) {
    case "no_extractable_text":
      return "No text found. Scanned PDFs aren't supported.";
    // ADR-0159 (#1350): left out of the search at the plan's limit of indexed knowledge; agents can't find it.
    case "storage_limit_reached":
      return "Not searchable: this workspace reached its plan's limit of indexed knowledge.";
    default:
      return "It couldn't be indexed. Upload it again.";
  }
}
