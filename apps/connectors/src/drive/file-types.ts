// Derived from the Dust connectors: connectors/src/connectors/google_drive/temporal/mime_types.ts
// (getMimeTypesToDownload, MIME_TYPES_TO_EXPORT) and temporal/file/sync_one_file.ts (the size guard), commit
// 8320e01b96ba8533f2771360004e50733a2682db. Copyright (c) 2022 Stanislas Polu. MIT License: see LICENSE-DUST next to
// package.json.

// #253: what the sync does with each item of Drive. D2 of epic #2: Google Docs, Slides and Sheets, PDF, DOCX, PPTX,
// TXT, MD and CSV, up to 50 MB a file; image, audio and code left out. Unlike Dust, a skipped file is kept with its
// reason, so the sync's state counts it.

/** The types of file the sync reads, each read its own way (drive/read.ts). */
export type DriveFileKind =
  | "google_doc"
  | "google_slides"
  | "google_sheet"
  | "pdf"
  | "docx"
  | "pptx"
  | "csv"
  | "md"
  | "txt";

/** Why a file is not read: its type is not among those the Library takes, or it is past 50 MB. */
export type SkipReason = "unsupported_type" | "too_large";

/** The most bytes of a file the sync downloads, the same 50 MB as a file sent to the Library (ADR-0046). */
const MAX_FILE_BYTES = 50 * 1024 * 1024;

const BY_MIME_TYPE: Record<string, DriveFileKind | "folder"> = {
  "application/vnd.google-apps.folder": "folder",
  "application/vnd.google-apps.document": "google_doc",
  "application/vnd.google-apps.presentation": "google_slides",
  "application/vnd.google-apps.spreadsheet": "google_sheet",
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "text/csv": "csv",
  "text/markdown": "md",
  "text/x-markdown": "md",
};

/**
 * Drive gives `text/plain` to any text it does not know, code included: such a file is read by its extension, and
 * one without an extension is text.
 */
function plainTextKind(name: string): DriveFileKind | undefined {
  const dot = name.lastIndexOf(".");
  const extension = dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
  if (extension === "md" || extension === "markdown") return "md";
  if (extension === "" || extension === "txt" || extension === "text") return "txt";
  return undefined;
}

/** A folder to go into, a file to read and how, or a file to skip with the reason. */
export function driveItemOf(file: {
  mimeType: string;
  name: string;
  size?: string | undefined;
}): { kind: "folder" } | { kind: DriveFileKind } | { skip: SkipReason } {
  const kind = file.mimeType === "text/plain" ? plainTextKind(file.name) : BY_MIME_TYPE[file.mimeType];
  if (kind === undefined) return { skip: "unsupported_type" };
  if (kind === "folder") return { kind };
  // Google's own formats have no size; what they export is cut at the ceiling of text instead.
  if (file.size !== undefined && Number(file.size) > MAX_FILE_BYTES) return { skip: "too_large" };
  return { kind };
}
