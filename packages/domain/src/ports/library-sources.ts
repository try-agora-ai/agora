// The sources of the Library kept by the Connectors (ADR-0044): the files an Owner sends (#246) and the connectors of the
// Connections an Owner authorized by OAuth (#251). The implementation calls the Connectors over HTTP; no type of their
// contract appears here. Ids are bare (ADR-0013), but a node keeps the Core's id (`notion-…`). Every method rejects
// when the Connectors could not be asked.

import type { Result } from "../platform/result.ts";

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
  /** #298: the user who sent it, bare; null for a file sent before the Connectors kept it. */
  uploadedBy: string | null;
  createdAt: Date;
};

/**
 * A root at the top of what the Connection's account sees, and whether the Owner selected it: a page or a database of
 * Notion, a folder or a shared drive of Google Drive (#253).
 */
export type SourceRoot = {
  id: string;
  kind: "page" | "database" | "folder" | "shared_drive";
  title: string;
  selected: boolean;
};

/**
 * #318: the roots of a Connection as the Connectors last read them, when that read began (null before the first one
 * ends), and whether a read is under way. Google Drive's are read on each request.
 */
export type SourceRootList = { roots: SourceRoot[]; readAt: Date | null; reading: boolean };

/**
 * Why a Connection needs reconnecting (#255): the vault no longer gives its credential (the provider refused to renew
 * it), or the provider refused the token it gave.
 */
export type ReconnectReason = "credential_invalid" | "provider_unauthorized";

/**
 * How the sync of a Connection stands (#251): its documents, those cut at the ceiling of text, those that failed, and
 * the files it skipped, by reason (#253): a type the Library does not take, or past 50 MB. A Connection whose
 * credential stopped working needs reconnecting, and its cycles wait for an Owner to reconnect it (#255).
 */
export type SourceSync = {
  connectionState: "authorized" | "needs_reconnecting";
  reconnectReason: ReconnectReason | null;
  /** #298: since when it needs reconnecting; null while authorized, or when that was not kept. */
  needsReconnectingSince: Date | null;
  status: "not_started" | "syncing" | "synced" | "error";
  selection: string[];
  documents: number;
  truncated: number;
  failed: number;
  skipped: { unsupportedType: number; tooLarge: number };
  startedAt: Date | null;
  finishedAt: Date | null;
  errorCode: string | null;
  /** #317: why the sync is delayed by a failure that may resolve itself, and since when; null while nothing delays it. */
  delayedCode: string | null;
  delayedSince: Date | null;
};

/** The source did not answer, or refused the Connection's credential. */
type SourceUnavailable = { code: "source_unavailable" };

/** #298: what is under a node of the source, as its account sees it now: a page or a database, a folder. */
export type SourceChild = { id: string; kind: SourceRoot["kind"]; title: string };

/**
 * #298: a document of a Connection cut at the ceiling of text, or a file its sync skipped, never its text: its node and
 * the one it sits in, which the Core names, and why. Only a skipped file has a name here, since the Core never had it.
 */
export type SourceDocument = {
  id: string;
  kind: string;
  parentId: string | null;
  name: string | null;
  reason: "cut" | "unsupported_type" | "too_large";
};

type SourceDocumentPage = { documents: SourceDocument[]; nextCursor: string | null };

/**
 * #1319: what a workspace keeps in the Connectors: the files sent to the Library that were not removed, by data source,
 * and the attachments of the Rooms' messages. Only ids and numbers.
 */
export type SourceStorage = {
  dataSources: Array<{ dataSourceId: string; files: number; fileBytes: number }>;
  attachments: { files: number; bytes: number };
  /** The files asked for one by one that are the workspace's and active, with their bytes; ids bare. */
  files: Array<{ fileId: string; sizeBytes: number }>;
};

export type LibrarySources = {
  /** #1319: the sums of the workspace's files and attachments, and the bytes of each of `fileIds` (bare). */
  storageUsage(workspaceId: string, fileIds: string[]): Promise<SourceStorage>;
  /** Stores the file, records it and puts its text on the queue to the Core's data source of the Connection. */
  storeFile(input: {
    workspaceId: string;
    connectionId: string;
    dataSourceId: string;
    name: string;
    kind: LibraryFileKind;
    content: Uint8Array<ArrayBuffer>;
    /** #298: the user who sent it. */
    uploadedBy: string;
  }): Promise<LibraryFile>;
  /** The files of the Connection, in its workspace, the newest first; with `fileIds` (#298), only those among them. */
  listFiles(workspaceId: string, connectionId: string, fileIds?: string[]): Promise<LibraryFile[]>;
  /**
   * #316: whether the Connection still lists the file in its workspace. `source_unavailable` when the Connectors could
   * not be asked, as for the removal that asks it.
   */
  isFileListed(workspaceId: string, connectionId: string, fileId: string): Promise<Result<boolean, SourceUnavailable>>;
  /**
   * #250: an address that downloads the file as it was sent, for a few minutes; undefined when the workspace has no
   * such file.
   */
  fileUrl(workspaceId: string, fileId: string): Promise<string | undefined>;
  /**
   * The connector of a Connection authorized by OAuth, created the first time; the same input again changes nothing.
   * The Connectors read the source with the credential's access token, which only the vault and they see.
   */
  ensureConnector(input: {
    workspaceId: string;
    connectionId: string;
    provider: "notion" | "google_drive";
    dataSourceId: string;
    credentialId: string;
  }): Promise<void>;
  /** The roots at the top of what the Connection's account sees, by title, as last read. */
  listRoots(workspaceId: string, connectionId: string): Promise<Result<SourceRootList, SourceUnavailable>>;
  /** #318: starts a read of the roots again, or joins the one under way; answers the roots as last read meanwhile. */
  refreshRoots(workspaceId: string, connectionId: string): Promise<Result<SourceRootList, SourceUnavailable>>;
  /**
   * Replaces the selection with `rootIds` and starts its sync. `root_not_found` when one of them is not a root the
   * integration sees now.
   */
  selectRoots(
    workspaceId: string,
    connectionId: string,
    rootIds: string[],
  ): Promise<Result<SourceSync, SourceUnavailable | { code: "root_not_found" }>>;
  /**
   * #298: what is under the node of the source, for the choice of what to sync. `node_not_found` when the account does
   * not see it.
   */
  listChildren(
    workspaceId: string,
    connectionId: string,
    node: { id: string; kind: SourceRoot["kind"] },
  ): Promise<Result<SourceChild[], SourceUnavailable | { code: "node_not_found" }>>;
  /**
   * #298: a page of the Connection's documents cut at the ceiling of text, or of the files its sync skipped, after the
   * `nextCursor` of the page before; `undefined` while the Connection has no connector.
   */
  listDocuments(
    workspaceId: string,
    connectionId: string,
    page: { list: "cut" | "skipped"; after?: string | undefined; limit: number },
  ): Promise<SourceDocumentPage | undefined>;
  /** How the sync stands; `undefined` while the Connection has no connector. */
  readSync(workspaceId: string, connectionId: string): Promise<SourceSync | undefined>;
  /**
   * #316: an Owner removed the Connection. Its connector stops, so nothing reads the source again; its files, if it is
   * the files', leave the list; and its data source leaves the Core with every document. Repeating it is safe and
   * finishes what an earlier call left. `source_unavailable` when the Connectors, or the Core behind them, could not do
   * it now.
   */
  removeConnection(input: {
    workspaceId: string;
    connectionId: string;
    dataSourceId: string;
  }): Promise<Result<void, SourceUnavailable>>;
  /**
   * #316: an Owner removed the file: it leaves the Core, then the list. Repeating it is safe. `file_not_found` when
   * the workspace never had such a file; `source_unavailable` when the Connectors, or the Core, could not do it now.
   */
  removeFile(
    workspaceId: string,
    fileId: string,
  ): Promise<Result<void, SourceUnavailable | { code: "file_not_found" }>>;
  /**
   * An Owner reconnected the Connection (#255): its connector no longer needs reconnecting, and its cycles go on from
   * where they stopped; with `accountChanged`, another account than the one last loaded (Google Drive), which stays
   * asked for until the Connectors take it, its sync loads everything again. A Connection without a connector yet has
   * nothing to resume. `source_unavailable` when the Connectors could not be asked or did not take it.
   */
  reconnected(
    workspaceId: string,
    connectionId: string,
    accountChanged: boolean,
  ): Promise<Result<void, SourceUnavailable>>;
};
