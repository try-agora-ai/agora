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
  status: "not_started" | "syncing" | "synced" | "error";
  selection: string[];
  documents: number;
  truncated: number;
  failed: number;
  skipped: { unsupportedType: number; tooLarge: number };
  startedAt: Date | null;
  finishedAt: Date | null;
  errorCode: string | null;
};

/** The source did not answer, or refused the Connection's credential. */
type SourceUnavailable = { code: "source_unavailable" };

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
  /** How the sync stands; `undefined` while the Connection has no connector. */
  readSync(workspaceId: string, connectionId: string): Promise<SourceSync | undefined>;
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
