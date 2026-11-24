import type { Deps } from "@agora/domain";
import { recordLibraryUpload } from "@agora/telemetry";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { problem } from "./problem.ts";

// The answers of a file sent to the Library (#246), or straight to a Collection (#911): the same limits and words.

// Room for the parts and the headers of the form around the file itself.
const FORM_OVERHEAD_BYTES = 64 * 1024;

export const fileTooLarge = (c: Context, maxBytes: number) =>
  problem(c, {
    status: 413,
    code: "payload_too_large",
    title: "The file is too large",
    detail: `file: Send a file of at most ${Math.floor(maxBytes / (1024 * 1024))} MB.`,
  });

export const fileTypeNotSupported = (c: Context) =>
  problem(c, {
    status: 415,
    code: "file_type_not_supported",
    title: "The Library does not take this type of file yet",
    detail: "file: Send a Markdown (.md) or text (.txt) file.",
  });

/**
 * ADR-0159 (#1350): the file would take the workspace past its plan's limit of files kept. 402, as running out of
 * credits: what frees it is a bigger plan or removing files, not sending again.
 */
export const STORAGE_LIMIT_REACHED = {
  status: 402,
  code: "storage_limit_reached",
  title: "Storage limit reached",
  detail: "file: This workspace reached its plan's storage limit. Remove files or upgrade the plan to upload more.",
} as const;

export const storageLimitReached = (c: Context) => problem(c, STORAGE_LIMIT_REACHED);

/** A body past the limit is refused before it is read whole; the use case checks the file itself. */
export const fileBodyLimit = (deps: Pick<Deps, "libraryUpload">) =>
  bodyLimit({
    maxSize: deps.libraryUpload.maxBytes + FORM_OVERHEAD_BYTES,
    onError: (c) => {
      recordLibraryUpload("file_too_large");
      return fileTooLarge(c, deps.libraryUpload.maxBytes);
    },
  });
