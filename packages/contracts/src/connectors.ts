import { z } from "zod";
import { AttachmentKind } from "./attachments.ts";
import { SourceNodeId, SourceRootKind } from "./connections.ts";
import { CoreContract } from "./core.generated.ts";
import { CredentialsContract } from "./credentials.generated.ts";
import { ConnectionId, FileId, RoomId, UserId } from "./ids.ts";

// The bodies of the Connectors' internal HTTP (ADR-0044), which only the API calls. They are in the Core's form
// (snake_case), because an upsert request is forwarded to the Core as it is.

/** The types of file the Library takes: text (#246), and the ones the Core extracts the text of (#249). */
const FileKind = z.enum(["md", "txt", "pdf", "docx", "pptx", "csv"]);

/** How a document's trip to the Core ended: kept whole, cut at the Core's ceiling (ADR-0042), or failed. */
const UpsertStatus = z.enum(["queued", "indexed", "truncated", "failed"]);

/** The part of `POST /v1/files` beside the file itself: where the file belongs. Never its text. */
const FileMetadata = z.strictObject({
  workspace_id: CoreContract.WorkspaceId,
  connection_id: ConnectionId,
  /** The data source of the Connection in the Core, which the file's document goes to. */
  data_source_id: CoreContract.DataSourceId,
  name: z.string().min(1).max(255),
  kind: FileKind,
  /** #298: the person who sent the file, as the API authenticated them. */
  uploaded_by: UserId,
});

/** A file the Connectors keep, with the state of its last trip to the Core. */
const StoredFile = z.strictObject({
  file_id: FileId,
  name: z.string(),
  kind: FileKind,
  size_bytes: z.number().int().min(0),
  status: UpsertStatus,
  /** The bytes of text the Core kept, once it answered. */
  text_bytes: z.number().int().min(0).nullable(),
  /** Why it failed, as a code: never the Core's message, which may quote the file. */
  failure_code: z.string().nullable(),
  created_at: z.iso.datetime(),
  /** #298: who sent the file; null for a file sent before the Connectors kept it. */
  uploaded_by: UserId.nullable(),
});

/**
 * Query of `GET /v1/files`: the files of a Connection, or, with `file_ids` (#298), only those among them, comma
 * separated, at most the Core's 256 ids of a lookup.
 */
const FileListQuery = z.object({
  workspace_id: CoreContract.WorkspaceId,
  connection_id: ConnectionId,
  file_ids: z
    .string()
    .regex(/^file_[0-9a-f-]{36}(,file_[0-9a-f-]{36}){0,255}$/)
    .optional(),
});

const FileListResponse = z.strictObject({ files: z.array(StoredFile) });

/** #250: who asks for a file's temporary address: its workspace, which must be the file's. */
const FileUrlQuery = z.object({ workspace_id: CoreContract.WorkspaceId });

/** #250: an address that downloads the file as it was sent, until `expires_at`. */
const FileUrlResponse = z.strictObject({ url: z.url({ protocol: /^https?$/ }), expires_at: z.iso.datetime() });

const LatestUpsertQuery = z.object({
  workspace_id: CoreContract.WorkspaceId,
  data_source_id: CoreContract.DataSourceId,
  document_id: z.string().min(1).max(512),
});

const LatestUpsertResponse = z.strictObject({
  status: UpsertStatus,
  text_bytes: z.number().int().min(0).nullable(),
  attempts: z.number().int().min(0),
  failure_code: z.string().nullable(),
});

/**
 * Body of `PUT /v1/connectors` (#251): the connector of a Connection an Owner authorized, with its data source in the
 * Core and its credential in the vault (never a token). The same body again changes nothing.
 */
const ConnectorRequest = z.strictObject({
  workspace_id: CoreContract.WorkspaceId,
  connection_id: ConnectionId,
  provider: z.enum(["notion", "google_drive"]),
  data_source_id: CoreContract.DataSourceId,
  credential_id: CredentialsContract.CredentialId,
});

/** Query of the routes of one connector: `GET /v1/connectors/roots` and `GET /v1/connectors/sync`. */
const ConnectorQuery = z.object({ workspace_id: CoreContract.WorkspaceId, connection_id: ConnectionId });

/** A root at the top of what the Connection's account sees. Its title is never logged. */
const SourceRoot = z.strictObject({
  node_id: SourceNodeId,
  kind: SourceRootKind,
  title: z.string(),
  selected: z.boolean(),
});

/**
 * #318: the roots as the Connectors last read them, and when that read began (null before the first one ends), and
 * whether a read is under way. Google Drive's are read on each request.
 */
const RootListResponse = z.strictObject({
  roots: z.array(SourceRoot),
  read_at: z.iso.datetime().nullable(),
  reading: z.boolean(),
});

/** #318: body of `POST /v1/connectors/roots/refresh`: read Notion's roots again; the answer is the list as kept. */
const RootsRefreshRequest = z.strictObject({ workspace_id: CoreContract.WorkspaceId, connection_id: ConnectionId });

/** Body of `PUT /v1/connectors/selection`: the roots to sync, which replace the ones before. */
const SelectionRequest = z.strictObject({
  workspace_id: CoreContract.WorkspaceId,
  connection_id: ConnectionId,
  // No cap, as the API's body (connections.ts).
  root_ids: z.array(SourceNodeId),
});

/**
 * Body of `POST /v1/connectors/reconnected` (#255): an Owner reconnected the Connection, whose credential works again,
 * and whether with another account than before (Google Drive), whose sync then loads everything again.
 */
const ReconnectedRequest = z.strictObject({
  workspace_id: CoreContract.WorkspaceId,
  connection_id: ConnectionId,
  account_changed: z.boolean(),
});

/**
 * How the connector's sync stands, with its documents, how many were cut at the ceiling, how many failed, and how many
 * files it skipped, by reason (#253): a type the Library does not take, or past 50 MB. Notion's skips none. A connector
 * whose credential stopped working needs reconnecting (#255), and why: the vault no longer gives the credential, or the
 * provider refused its token; its cycles wait for the reconnection.
 */
const SyncResponse = z.strictObject({
  connection_state: z.enum(["authorized", "needs_reconnecting"]),
  reconnect_reason: z.enum(["credential_invalid", "provider_unauthorized"]).nullable(),
  status: z.enum(["not_started", "syncing", "synced", "error"]),
  selection: z.array(SourceNodeId),
  documents: z.number().int().min(0),
  truncated: z.number().int().min(0),
  failed: z.number().int().min(0),
  skipped: z.strictObject({ unsupported_type: z.number().int().min(0), too_large: z.number().int().min(0) }),
  started_at: z.iso.datetime().nullable(),
  finished_at: z.iso.datetime().nullable(),
  error_code: z.string().nullable(),
  /** #298: since when the connector needs reconnecting; null while authorized, or when that was not kept. */
  needs_reconnecting_since: z.iso.datetime().nullable(),
  /**
   * #317: the sync is delayed by a failure that may resolve itself (the source or the Core down), and goes on by itself
   * once it does: the code of its last attempt and since when; null while nothing delays it.
   */
  delayed_code: z.string().nullable(),
  delayed_since: z.iso.datetime().nullable(),
});

/**
 * Query of `GET /v1/connectors/documents` (#298): one page of the connector's documents cut at the ceiling of text, or of
 * the files its sync skipped, after the `next_cursor` of the page before.
 */
const DocumentListQuery = z.object({
  workspace_id: CoreContract.WorkspaceId,
  connection_id: ConnectionId,
  list: z.enum(["cut", "skipped"]),
  after: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/**
 * A document cut or a file skipped, never its text: its node and the one it sits in, which the Core names, and why. A
 * skipped file has a name of its own, since the Core never had it; a cut document is named by the Core.
 */
const ListedDocument = z.strictObject({
  node_id: SourceNodeId,
  kind: z.string(),
  parent_id: SourceNodeId.nullable(),
  name: z.string().nullable(),
  reason: z.enum(["cut", "unsupported_type", "too_large"]),
});

const DocumentListResponse = z.strictObject({
  documents: z.array(ListedDocument),
  next_cursor: z.uuid().nullable(),
});

/**
 * Query of `GET /v1/connectors/children` (#298): what is under a node of what the Connection's account sees, as the
 * source gives it now: a page of Notion, a folder or a shared drive of Google Drive. Its kind says where to look.
 */
const ChildListQuery = z.object({
  workspace_id: CoreContract.WorkspaceId,
  connection_id: ConnectionId,
  node_id: SourceNodeId,
  kind: SourceRootKind,
});

/** The pages and databases under a page, or the folders under a folder or a shared drive, by title. */
const ChildListResponse = z.strictObject({
  children: z.array(z.strictObject({ node_id: SourceNodeId, kind: SourceRootKind, title: z.string() })),
});

/**
 * Body of `POST /v1/connections/remove` (#316): an Owner removed the Connection. Its connector, if it has one, stops,
 * its files, if it is the files', are marked removed, and its data source leaves the Core. Repeating it is safe.
 */
const ConnectionRemovalRequest = z.strictObject({
  workspace_id: CoreContract.WorkspaceId,
  connection_id: ConnectionId,
  data_source_id: CoreContract.DataSourceId,
});

/** Body of `POST /v1/files/{file_id}/remove` (#316): the file's workspace, which must be the file's. */
const FileRemovalRequest = z.strictObject({ workspace_id: CoreContract.WorkspaceId });

/** #316: `removed` is false when it was removed before: a repetition changes nothing. */
const RemovalResponse = z.strictObject({ removed: z.boolean() });

/**
 * #709: the part of `POST /v1/attachments` beside the file: the Room whose message it goes with, and who sent it. An
 * attachment is kept as it was sent and never goes to the Core: it is not in the Library's search.
 */
const AttachmentMetadata = z.strictObject({
  workspace_id: CoreContract.WorkspaceId,
  room_id: RoomId,
  name: z.string().min(1).max(255),
  kind: AttachmentKind,
  uploaded_by: UserId,
});

/** #709: an attachment the Connectors keep. */
const StoredAttachment = z.strictObject({
  file_id: FileId,
  name: z.string(),
  kind: AttachmentKind,
  size_bytes: z.number().int().min(0),
  uploaded_by: UserId,
  created_at: z.iso.datetime(),
});

/** #709: query of `GET /v1/attachments`: the attachments of a Room among `file_ids`, comma separated, at most 5. */
const AttachmentListQuery = z.object({
  workspace_id: CoreContract.WorkspaceId,
  room_id: RoomId,
  file_ids: z.string().regex(/^file_[0-9a-f-]{36}(,file_[0-9a-f-]{36}){0,4}$/),
});

const AttachmentListResponse = z.strictObject({ attachments: z.array(StoredAttachment) });

/** #709: who asks for an attachment's temporary address: its workspace and its Room, which must be the attachment's. */
const AttachmentUrlQuery = z.object({ workspace_id: CoreContract.WorkspaceId, room_id: RoomId });

/**
 * #709 (c2b): response of `GET /v1/attachments/{file_id}/content`, what an agent's run reads of an attachment: its text,
 * the image itself in base64, or why it cannot be read. Never logged.
 */
const AttachmentContentResponse = z.union([
  z.strictObject({ kind: z.literal("text"), text: z.string(), cut: z.boolean() }),
  z.strictObject({
    kind: z.literal("image"),
    media_type: z.enum(["image/png", "image/jpeg", "image/gif", "image/webp"]),
    data: z.base64(),
  }),
  z.strictObject({
    kind: z.literal("unreadable"),
    reason: z.enum(["unsupported_type", "not_text", "no_extractable_text", "file_unreadable"]),
  }),
]);

/**
 * #1319: body of `POST /v1/storage`: whose storage to sum and, with `file_ids`, the files the Collections chose one by
 * one, whose bytes come back each.
 */
const StorageUsageRequest = z.strictObject({
  workspace_id: CoreContract.WorkspaceId,
  // No cap on the count: one upload is one node of its Collection, and the body's limit bounds the list.
  file_ids: z.array(FileId).default([]),
});

const ByteCount = z.number().int().nonnegative();

/**
 * #1319: what a workspace keeps in the Connectors, for the API's daily storage snapshot: the files sent to the Library
 * that were not removed, by data source, and the attachments of messages. Only ids and numbers.
 */
const StorageUsageResponse = z.strictObject({
  data_sources: z.array(
    z.strictObject({ data_source_id: CoreContract.DataSourceId, files: ByteCount, file_bytes: ByteCount }),
  ),
  attachments: z.strictObject({ files: ByteCount, bytes: ByteCount }),
  /** The files among `file_ids` that are the workspace's and were not removed. */
  files: z.array(z.strictObject({ file_id: FileId, size_bytes: ByteCount })),
});

/** The requests and responses of the Connectors' internal HTTP API, by route. */
/**
 * ADR-0159 (#1350): the one call the Connectors make to the API, `GET /internal/connectors/workspaces/:workspace_id/
 * indexing`, before a document goes to the Core: whether the workspace's plan lets it index more. Only the answer.
 */
const IndexingParam = z.strictObject({ workspace_id: CoreContract.WorkspaceId });
const IndexingResponse = z.strictObject({ allowed: z.boolean() });

export const ConnectorsContract = {
  FileKind,
  FileMetadata,
  StoredFile,
  FileListQuery,
  FileListResponse,
  FileUrlQuery,
  FileUrlResponse,
  LatestUpsertQuery,
  LatestUpsertResponse,
  ConnectorRequest,
  ConnectorQuery,
  RootListResponse,
  RootsRefreshRequest,
  SelectionRequest,
  SyncResponse,
  ReconnectedRequest,
  DocumentListQuery,
  DocumentListResponse,
  ChildListQuery,
  ChildListResponse,
  ConnectionRemovalRequest,
  FileRemovalRequest,
  RemovalResponse,
  AttachmentMetadata,
  StoredAttachment,
  AttachmentListQuery,
  AttachmentListResponse,
  AttachmentUrlQuery,
  AttachmentContentResponse,
  StorageUsageRequest,
  StorageUsageResponse,
  IndexingParam,
  IndexingResponse,
} as const;
