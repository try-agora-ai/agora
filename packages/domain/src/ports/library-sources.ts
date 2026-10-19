// The sources of the Library kept by the Connectors (ADR-0044): for now, the files an Owner sends (#246). The
// implementation calls the Connectors over HTTP; no type of their contract appears here. Ids are bare (ADR-0013).
// Every method rejects when the Connectors could not be asked.

export type LibraryFileKind = "md" | "txt" | "pdf" | "docx" | "pptx" | "csv";

/** Where a file's text stands: on the queue, indexed, indexed but cut at the Core's ceiling, or failed. */
export type LibraryFileStatus = "queued" | "indexed" | "truncated" | "failed";

/** A file the Connectors keep: never its text. */
export type LibraryFile = {
  id: string;
  name: string;
  kind: LibraryFileKind;
  sizeBytes: number;
  status: LibraryFileStatus;
  textBytes: number | null;
  failureCode: string | null;
  createdAt: Date;
};

export type LibrarySources = {
  /** Stores the file, records it and puts its text on the queue to the Core's data source of the Connection. */
  storeFile(input: {
    workspaceId: string;
    connectionId: string;
    dataSourceId: string;
    name: string;
    kind: LibraryFileKind;
    content: Uint8Array<ArrayBuffer>;
  }): Promise<LibraryFile>;
  /** The files of the Connection, in its workspace, the newest first. */
  listFiles(workspaceId: string, connectionId: string): Promise<LibraryFile[]>;
  /**
   * #250: an address that downloads the file as it was sent, for a few minutes; undefined when the workspace has no
   * such file.
   */
  fileUrl(workspaceId: string, fileId: string): Promise<string | undefined>;
};
