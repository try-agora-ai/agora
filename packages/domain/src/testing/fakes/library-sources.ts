import { uuidv7 } from "../../platform/ids.ts";
import type { LibraryFile, LibraryFileStatus, LibrarySources } from "../../ports/library-sources.ts";

type StoreFileInput = Parameters<LibrarySources["storeFile"]>[0];
type StoredFile = LibraryFile & { workspaceId: string; connectionId: string; dataSourceId: string };

/**
 * The Connectors faked in memory: what reached them is in `received`, and a file's trip to the Core ends when the
 * test says so, with `finish`. A file belongs to one workspace and Connection, as in the Connectors.
 */
export class FakeLibrarySources implements LibrarySources {
  readonly received: StoreFileInput[] = [];
  private readonly files: StoredFile[] = [];

  async storeFile(input: StoreFileInput): Promise<LibraryFile> {
    this.received.push(input);
    const now = new Date();
    const file: StoredFile = {
      id: uuidv7(now),
      name: input.name,
      kind: input.kind,
      sizeBytes: input.content.byteLength,
      status: "queued",
      textBytes: null,
      failureCode: null,
      createdAt: now,
      workspaceId: input.workspaceId,
      connectionId: input.connectionId,
      dataSourceId: input.dataSourceId,
    };
    this.files.push(file);
    return this.toFile(file);
  }

  async listFiles(workspaceId: string, connectionId: string): Promise<LibraryFile[]> {
    return this.files
      .filter((file) => file.workspaceId === workspaceId && file.connectionId === connectionId)
      .reverse()
      .map((file) => this.toFile(file));
  }

  /** An address that names the workspace and the file, for a test to tell which file it opens. */
  async fileUrl(workspaceId: string, fileId: string): Promise<string | undefined> {
    const file = this.files.find((candidate) => candidate.id === fileId && candidate.workspaceId === workspaceId);
    return file && `https://files.test/${workspaceId}/${fileId}`;
  }

  /** Ends the file's trip to the Core, as the upsert queue would. */
  finish(fileId: string, outcome: { status: Exclude<LibraryFileStatus, "queued">; textBytes?: number }): void {
    const file = this.files.find((candidate) => candidate.id === fileId);
    if (!file) throw new Error(`FakeLibrarySources: no file ${fileId}`);
    file.status = outcome.status;
    file.textBytes = outcome.textBytes ?? null;
    file.failureCode = outcome.status === "failed" ? "core_refused" : null;
  }

  private toFile({ workspaceId: _w, connectionId: _c, dataSourceId: _d, ...file }: StoredFile): LibraryFile {
    return { ...file };
  }
}
