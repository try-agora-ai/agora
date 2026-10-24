import { z } from "zod";
import { FileId, UserId } from "./ids.ts";

// The files an Owner sends to the Library (#246): Library → Connections → Files. MD and TXT (#246); PDF, DOCX, PPTX and
// CSV, whose text the Core extracts (#249).

/** #316: the file of `DELETE /library/files/{fileId}`. */
export const LibraryFileParam = z.strictObject({ fileId: FileId });

/** Form of `POST /library/files`: the file, in the part named `file`. Its type and size are checked by the API. */
export const UploadLibraryFileForm = z.object({ file: z.file() });

/**
 * A file of the Library and where its text stands: on the queue, indexed, indexed but cut at the Core's ceiling of
 * text (`truncated`), or failed.
 */
export const LibraryFileResponse = z.strictObject({
  id: FileId,
  name: z.string(),
  kind: z.enum(["md", "txt", "pdf", "docx", "pptx", "csv"]),
  sizeBytes: z.number().int().min(0),
  status: z.enum(["queued", "indexed", "truncated", "failed"]),
  /** The bytes of text the Core kept, once indexed. */
  textBytes: z.number().int().min(0).nullable(),
  /** Why it failed, as a code, never as a message. */
  failureCode: z.string().nullable(),
  createdAt: z.iso.datetime(),
  /** #298: who sent the file; null for a file sent before that was kept. */
  uploadedBy: z.strictObject({ id: UserId, name: z.string().nullable() }).nullable(),
});
export type LibraryFileResponse = z.infer<typeof LibraryFileResponse>;

/**
 * Response of `GET /library/files`: the newest first, and who connected Files (#298): the person who sent the first
 * file, and when; null while none was sent.
 */
export const LibraryFileListResponse = z.strictObject({
  files: z.array(LibraryFileResponse),
  connectedBy: z.strictObject({ id: UserId, name: z.string().nullable() }).nullable(),
  connectedAt: z.iso.datetime().nullable(),
});
export type LibraryFileListResponse = z.infer<typeof LibraryFileListResponse>;
