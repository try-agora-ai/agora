import type { Deps } from "../deps.ts";
import { findFilesOfConnection } from "./files.repo.ts";

/** What the Connectors know of a file: never its text. */
export type FileView = {
  id: string;
  name: string;
  kind: "md" | "txt";
  sizeBytes: number;
  status: "queued" | "indexed" | "truncated" | "failed";
  textBytes: number | null;
  failureCode: string | null;
  createdAt: Date;
};

/** The files of a Connection, in its workspace only, with the state of each one's trip to the Core. */
export async function listFiles(
  deps: Pick<Deps, "db">,
  input: { workspaceId: string; connectionId: string },
): Promise<FileView[]> {
  const rows = await findFilesOfConnection(deps.db, input.workspaceId, input.connectionId);
  return rows.map(({ textCut, ...file }) => ({
    ...file,
    // D2 of epic #2: a text cut here reaches the Core under its own ceiling, which keeps it whole and says indexed.
    status: textCut && file.status === "indexed" ? "truncated" : file.status,
  }));
}
