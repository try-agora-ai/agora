import { z } from "zod";
import { SourceNodeId, SourceRootKind } from "./connections.ts";
import { CoreContract } from "./core.generated.ts";
import { CredentialsContract } from "./credentials.generated.ts";
import { ConnectionId, FileId } from "./ids.ts";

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
});

const FileListQuery = z.object({ workspace_id: CoreContract.WorkspaceId, connection_id: ConnectionId });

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
});

/** The requests and responses of the Connectors' internal HTTP API, by route. */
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
} as const;
