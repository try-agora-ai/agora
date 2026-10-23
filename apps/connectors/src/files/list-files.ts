import type { ConnectorsContract } from "@agora/contracts";
import type { z } from "zod";
import type { Deps } from "../deps.ts";
import { findFilesOfConnection } from "./files.repo.ts";

/** What the Connectors know of a file: never its text. */
export type FileView = {
  id: string;
  name: string;
  kind: z.infer<typeof ConnectorsContract.FileKind>;
  sizeBytes: number;
  status: "queued" | "indexed" | "truncated" | "failed";
  textBytes: number | null;
  failureCode: string | null;
  /** #298: the API's user who sent it, bare; null for a file sent before it was kept. */
  uploadedBy: string | null;
  createdAt: Date;
};

/**
 * The files of a Connection, in its workspace only, with the state of each one's trip to the Core; with `fileIds`
 * (#298), only those among them.
 */
export async function listFiles(
  deps: Pick<Deps, "db">,
  input: { workspaceId: string; connectionId: string; fileIds?: string[] | undefined },
): Promise<FileView[]> {
  const rows = await findFilesOfConnection(deps.db, input.workspaceId, input.connectionId, input.fileIds);
  return rows.map(({ textCut, extractionFailureCode, status, failureCode, ...file }) => {
    // #249: the Core gave no text, so there is no upsert; the reason is the file's state.
    if (extractionFailureCode !== null) return { ...file, status: "failed", failureCode: extractionFailureCode };
    // `uploaded_file_upsert_or_failure_check` gives every other file its upsert.
    if (status === null) throw new Error("A file has neither an upsert nor a failure");
    // D2 of epic #2: a text cut here, or by the extraction, reaches the Core under its own ceiling, which keeps it
    // whole and says indexed.
    return { ...file, failureCode, status: textCut && status === "indexed" ? "truncated" : status };
  });
}
