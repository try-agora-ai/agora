import { z } from "zod";
import { CoreContract } from "./core.generated.ts";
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
} as const;
