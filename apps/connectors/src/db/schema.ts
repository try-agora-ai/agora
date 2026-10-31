import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgSequence,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

// The tables of the Connectors' own database, `agora_connectors` (ADR-0004). No other service reads them.

/**
 * #288: the version of each write the Connectors send to the Core, upsert or removal, taken when a read of the source
 * begins and when a removal is asked. A sequence only grows, across transactions, restarts and connections, so the Core
 * can keep the last version of each document and refuse an older write that arrives after it.
 */
export const coreWriteVersion = pgSequence("core_write_version");

/**
 * One document put on the upsert queue (#244): where its payload is in the object storage and how its trip to the
 * Core ended. Never the document's text or title: those stay in the payload.
 */
export const documentUpsert = pgTable(
  "document_upsert",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    /** The Core's data source, bare (ADR-0013). */
    dataSourceId: uuid("data_source_id").notNull(),
    /** The source's own key of the document (a Notion page, a Drive file). */
    documentId: text("document_id").notNull(),
    /** The object of the payload: the Core's upsert request, exactly as it is sent. */
    payloadKey: text("payload_key").notNull(),
    status: text("status", { enum: ["queued", "indexed", "truncated", "failed"] }).notNull(),
    /** The bytes of text the Core kept, after its ceiling (ADR-0042). */
    textBytes: bigint("text_bytes", { mode: "number" }),
    /** The attempts of the call to the Core so far. */
    attempts: integer("attempts").notNull().default(0),
    /**
     * #337: whether a sync cut the text at the ceiling before putting it on the queue, so a node counts as cut by the
     * write the Core holds, not by its own read. Null when the caller does not say (the API, an uploaded file, whose
     * row keeps it) and in the rows from before it.
     */
    textCut: boolean("text_cut"),
    /**
     * #337: the version the upsert goes to the Core with, as its payload keeps it (#288), so a node counts by the
     * highest write the Core accepted, whatever order the writes went on the queue in. Null in the rows from before it.
     */
    version: bigint("version", { mode: "number" }),
    /** Why it failed, as a code: never the Core's message, which may quote the document. */
    failureCode: text("failure_code"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    /** #325: when Temporal confirmed the upsert's workflow, started then or found started before; null while unknown. */
    launchConfirmedAt: timestamp("launch_confirmed_at", { withTimezone: true }),
    /** #325: how many times the recovery launched the upsert again while its launch was unconfirmed. */
    launchRecoveries: integer("launch_recoveries").notNull().default(0),
    /** #325: from when the recovery may launch the upsert again, if its launch is still unconfirmed by then. */
    nextRecoveryAt: timestamp("next_recovery_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // #325: what the recovery looks for, the queued upserts whose launch is unconfirmed, by when they are due.
    index("document_upsert_recovery_idx")
      .on(table.nextRecoveryAt)
      .where(sql`${table.status} = 'queued' and ${table.launchConfirmedAt} is null`),
    check("document_upsert_status_check", sql`${table.status} in ('queued', 'indexed', 'truncated', 'failed')`),
    index("document_upsert_document_idx").on(table.workspaceId, table.dataSourceId, table.documentId, table.createdAt),
    // The target of the composite foreign key of `uploaded_file`: a file points only at an upsert of its workspace.
    unique("document_upsert_workspace_id_id_key").on(table.workspaceId, table.id),
    check(
      "document_upsert_finished_check",
      sql`(${table.status} = 'queued') = (${table.finishedAt} is null) and (${table.status} = 'failed') = (${table.failureCode} is not null)`,
    ),
  ],
);

/**
 * A file an Owner sent to the Library (#246): where it is in the object storage and which upsert took its text to the
 * Core, whose row says how that ended. The name is kept to list the file; it never goes to a log.
 */
export const uploadedFile = pgTable(
  "uploaded_file",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    /** The API's Connection of kind `files`, bare (ADR-0013); the API's database holds the row. */
    connectionId: uuid("connection_id").notNull(),
    /** The Core's data source of that Connection, bare. */
    dataSourceId: uuid("data_source_id").notNull(),
    name: text("name").notNull(),
    kind: text("kind", { enum: ["md", "txt", "pdf", "docx", "pptx", "csv"] }).notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    /** The object of the file as it was sent. */
    blobKey: text("blob_key").notNull(),
    /** Null when the Core gave no text of the file (#249): then nothing went on the queue. */
    upsertId: uuid("upsert_id"),
    /** Why the Core gave no text (`no_extractable_text`, `file_unreadable`): the file's state, without an upsert. */
    extractionFailureCode: text("extraction_failure_code"),
    /** The text was cut at the ceiling before it went to the Core (D2 of epic #2), which then keeps it whole. */
    textCut: boolean("text_cut").notNull(),
    /**
     * #298: the API's user who sent the file, bare (ADR-0013); the API's database holds the person. Null for a file
     * sent before it was kept.
     */
    uploadedBy: uuid("uploaded_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    /**
     * #316: an Owner removed the file, or the Connection of the files: it left the Core and every list, and the row and
     * the object in the storage stay (ADR-0024).
     */
    status: text("status", { enum: ["active", "removed"] })
      .notNull()
      .default("active"),
    removedAt: timestamp("removed_at", { withTimezone: true }),
  },
  (table) => [
    check("uploaded_file_status_check", sql`${table.status} in ('active', 'removed')`),
    check("uploaded_file_removed_at_check", sql`(${table.status} = 'removed') = (${table.removedAt} is not null)`),
    check("uploaded_file_kind_check", sql`${table.kind} in ('md', 'txt', 'pdf', 'docx', 'pptx', 'csv')`),
    // A file either went on the queue or failed its extraction, never both nor neither.
    check(
      "uploaded_file_upsert_or_failure_check",
      sql`(${table.upsertId} is null) = (${table.extractionFailureCode} is not null)`,
    ),
    foreignKey({
      name: "uploaded_file_upsert_fk",
      columns: [table.workspaceId, table.upsertId],
      foreignColumns: [documentUpsert.workspaceId, documentUpsert.id],
    }),
    index("uploaded_file_connection_idx").on(table.workspaceId, table.connectionId, table.createdAt),
  ],
);

/**
 * The connector of a Connection an Owner authorized by OAuth (#251): where its documents go in the Core, which
 * credential of the vault reads the source, what the Owner selected and how its last sync stands. The id is the API's
 * Connection, bare (ADR-0013); the API's database holds that row.
 */
export const connector = pgTable(
  "connector",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    provider: text("provider", { enum: ["notion", "google_drive"] }).notNull(),
    /** The Core's data source of the Connection, bare. */
    dataSourceId: uuid("data_source_id").notNull(),
    /** The vault's credential of the Connection, bare: never the token itself. */
    credentialId: uuid("credential_id").notNull(),
    /**
     * The node ids of the roots the Owner selected (`notion-…`, `gdrive-…`); what is under them follows, always dynamic
     * (#2).
     */
    selection: text("selection").array().notNull().default(sql`'{}'::text[]`),
    /** The sync under way or the last one: a new selection starts a new one, and the one before stops. */
    syncId: uuid("sync_id"),
    syncStatus: text("sync_status", { enum: ["not_started", "syncing", "synced", "error"] }).notNull(),
    syncStartedAt: timestamp("sync_started_at", { withTimezone: true }),
    syncFinishedAt: timestamp("sync_finished_at", { withTimezone: true }),
    /** Why the last sync stopped, as a code: never the provider's message. */
    syncErrorCode: text("sync_error_code"),
    /**
     * #317: the sync is delayed, by a failure that may resolve itself (the source or the Core down): why, as the code of
     * its last attempt, and since when. Its workflow waits and takes the step again; null once a step goes through, and
     * on a sync that is not under way or synced.
     */
    syncDelayedCode: text("sync_delayed_code"),
    syncDelayedSince: timestamp("sync_delayed_since", { withTimezone: true }),
    /**
     * #252: the cursor of the incremental cycle, the time its last look at Notion began. The next cycle reads what
     * Notion says was edited since, less a margin; set when a selection starts its sync.
     */
    changesSince: timestamp("changes_since", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    /**
     * #255: whether the credential still works. One that stopped needs reconnecting, for a reason: the vault no longer
     * gives it (`credential_invalid`) or the provider refused its token (`provider_unauthorized`); the sync's cycles
     * wait for an Owner to reconnect it, and nothing leaves the index meanwhile.
     */
    connectionState: text("connection_state", { enum: ["authorized", "needs_reconnecting"] })
      .notNull()
      .default("authorized"),
    reconnectReason: text("reconnect_reason", { enum: ["credential_invalid", "provider_unauthorized"] }),
    /**
     * #298: when the Connection last began to need reconnecting; null while it is authorized, and for one that needed
     * it before this was kept.
     */
    needsReconnectingSince: timestamp("needs_reconnecting_since", { withTimezone: true }),
    /**
     * How many times an Owner reconnected the Connection: a batch marks it as needing reconnecting only if no
     * reconnection came after it read this, so a credential that failed before a reconnection does not undo it.
     */
    reconnections: integer("reconnections").notNull().default(0),
    /**
     * #318: the read of Notion's roots under way, null when none is: a refresh asked while one runs joins it. Google
     * Drive's roots are read on each request and never stored.
     */
    rootsReadId: uuid("roots_read_id"),
    /** #318: when the last read of the roots that ended began: what `notion_root` holds is Notion as of then. */
    rootsReadAt: timestamp("roots_read_at", { withTimezone: true }),
    /** #318: why the last read of the roots stopped, as a code; null once one ends. Never Notion's message. */
    rootsReadErrorCode: text("roots_read_error_code"),
    /**
     * #316: an Owner removed the Connection: the connector is as one that does not exist, so its sync stops at its next
     * step and nothing reads the source again; the row stays (ADR-0024).
     */
    status: text("status", { enum: ["active", "removed"] })
      .notNull()
      .default("active"),
    removedAt: timestamp("removed_at", { withTimezone: true }),
  },
  (table) => [
    check("connector_status_check", sql`${table.status} in ('active', 'removed')`),
    check("connector_removed_at_check", sql`(${table.status} = 'removed') = (${table.removedAt} is not null)`),
    check("connector_provider_check", sql`${table.provider} in ('notion', 'google_drive')`),
    check("connector_connection_state_check", sql`${table.connectionState} in ('authorized', 'needs_reconnecting')`),
    check(
      "connector_reconnect_reason_check",
      // `is not null` first: an `in` over a null reason is null, and a check lets a null through.
      sql`case when ${table.connectionState} = 'needs_reconnecting' then ${table.reconnectReason} is not null and ${table.reconnectReason} in ('credential_invalid', 'provider_unauthorized') else ${table.reconnectReason} is null end`,
    ),
    check(
      "connector_needs_reconnecting_since_check",
      sql`${table.connectionState} = 'needs_reconnecting' or ${table.needsReconnectingSince} is null`,
    ),
    check("connector_sync_status_check", sql`${table.syncStatus} in ('not_started', 'syncing', 'synced', 'error')`),
    check("connector_sync_error_check", sql`(${table.syncStatus} = 'error') = (${table.syncErrorCode} is not null)`),
    check(
      "connector_sync_delayed_check",
      sql`(${table.syncDelayedCode} is null) = (${table.syncDelayedSince} is null) and (${table.syncDelayedCode} is null or ${table.syncStatus} in ('syncing', 'synced'))`,
    ),
    // The target of the composite foreign keys of `notion_node` and `drive_node`: a node belongs to a connector of its
    // workspace.
    unique("connector_workspace_id_id_key").on(table.workspaceId, table.id),
  ],
);

/**
 * #318: a root of Notion, a page or a database at the top of what the integration sees, as the last read of the roots
 * found it: the dialog lists these instead of following Notion's search on each opening, and a read that ends replaces
 * them all. Its title is kept to list it and never goes to a log; nothing of its text is.
 */
export const notionRoot = pgTable(
  "notion_root",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    connectorId: uuid("connector_id").notNull(),
    /** The node id in the Core: `notion-<page>` or `notion-database-<database>`. */
    nodeId: text("node_id").notNull(),
    kind: text("kind", { enum: ["page", "database"] }).notNull(),
    title: text("title").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    check("notion_root_kind_check", sql`${table.kind} in ('page', 'database')`),
    unique("notion_root_connector_node_key").on(table.workspaceId, table.connectorId, table.nodeId),
    foreignKey({
      name: "notion_root_connector_fk",
      columns: [table.workspaceId, table.connectorId],
      foreignColumns: [connector.workspaceId, connector.id],
    }),
  ],
);

/**
 * A page or a database of Notion reached by a sync (#251), from a root the Owner selected: its parents up to that root,
 * and which upsert took it to the Core. It is also the sync's work list: a node is `pending` until its sync read it.
 * Never its title nor its text.
 */
export const notionNode = pgTable(
  "notion_node",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    connectorId: uuid("connector_id").notNull(),
    /** The node id in the Core: `notion-<page>` or `notion-database-<database>`. */
    nodeId: text("node_id").notNull(),
    kind: text("kind", { enum: ["page", "database"] }).notNull(),
    /** The node ids from this node up to its root, this one first: the Core's `parents`. */
    parents: text("parents").array().notNull(),
    /** The sync that last put the node on its work list. */
    syncId: uuid("sync_id").notNull(),
    /**
     * `removed` (#252): the sweep took it out of the Core, gone from Notion or from the selection. `removing`: the sweep
     * asked the Core to take it out, and the Core has not said it did.
     */
    status: text("status", { enum: ["pending", "done", "failed", "removing", "removed"] }).notNull(),
    upsertId: uuid("upsert_id"),
    /** The text was cut at the ceiling before it went to the Core (D2 of epic #2). */
    textCut: boolean("text_cut").notNull().default(false),
    /** Why Notion gave no page, as a code (`notion_not_found`). */
    failureCode: text("failure_code"),
    /**
     * #252: when the sync last began to read the node from Notion. A cycle reads it again only if Notion says it was
     * edited since, to the minute of Notion's times.
     */
    readAt: timestamp("read_at", { withTimezone: true }),
    /**
     * #252: when the sweep last asked the Core to take the node out, or the Core last answered a removal of it; it only
     * moves forward. A page that comes back counts again only once an upsert after it reached the Core, and a read that
     * began before it does not stand for the read after it.
     */
    removedAt: timestamp("removed_at", { withTimezone: true }),
    /**
     * #252: the oldest removal the sweep asked the Core for that never answered: it may still reach the Core, after any
     * read. It goes once that removal answers with nothing else asked or answered for the node since; while it is
     * there, each sweep reads again a node that is still in place.
     */
    removalId: uuid("removal_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    check("notion_node_kind_check", sql`${table.kind} in ('page', 'database')`),
    check("notion_node_status_check", sql`${table.status} in ('pending', 'done', 'failed', 'removing', 'removed')`),
    check("notion_node_failure_check", sql`(${table.status} = 'failed') = (${table.failureCode} is not null)`),
    unique("notion_node_connector_node_key").on(table.workspaceId, table.connectorId, table.nodeId),
    index("notion_node_pending_idx").on(table.workspaceId, table.connectorId, table.syncId, table.status),
    foreignKey({
      name: "notion_node_connector_fk",
      columns: [table.workspaceId, table.connectorId],
      foreignColumns: [connector.workspaceId, connector.id],
    }),
    foreignKey({
      name: "notion_node_upsert_fk",
      columns: [table.workspaceId, table.upsertId],
      foreignColumns: [documentUpsert.workspaceId, documentUpsert.id],
    }),
  ],
);

/**
 * A shared drive, a folder or a file of Google Drive reached by a sync (#253), from a root the Owner selected: its
 * parents up the chain of folders to that root, and which upsert took it to the Core. It is also the sync's work list:
 * a node is `pending` until its sync read it, and a file the sync does not read is `skipped`, with the reason, so the
 * state counts it. Never its name nor its text.
 */
export const driveNode = pgTable(
  "drive_node",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    connectorId: uuid("connector_id").notNull(),
    /** The node id in the Core: `gdrive-<id of the file in Drive>`. */
    nodeId: text("node_id").notNull(),
    kind: text("kind", { enum: ["shared_drive", "folder", "file"] }).notNull(),
    /** The node ids from this node up to its root, this one first: the Core's `parents`. */
    parents: text("parents").array().notNull(),
    /** The sync that last put the node on its work list. */
    syncId: uuid("sync_id").notNull(),
    /**
     * `removing` (#254): a cycle found it deleted, in the trash or out of the selection, and the Core has not said it
     * took it out yet; `removed` once it did.
     */
    status: text("status", { enum: ["pending", "done", "failed", "skipped", "removing", "removed"] }).notNull(),
    upsertId: uuid("upsert_id"),
    /** The text was cut at the ceiling, or at the rows of a table, before it went to the Core (D2 of epic #2). */
    textCut: boolean("text_cut").notNull().default(false),
    /** Why Drive or the Core gave no text, as a code (`drive_not_found`, `no_extractable_text`). */
    failureCode: text("failure_code"),
    /** Why the sync does not read the file (`unsupported_type`, `too_large`). */
    skipReason: text("skip_reason", { enum: ["unsupported_type", "too_large"] }),
    /**
     * #298: the name of a file the sync skips, so the Connection's page can list it: Drive's name is in the Core only
     * for what the sync read. Kept only while the node is `skipped`, and never logged.
     */
    skippedName: text("skipped_name"),
    /**
     * #254: Drive's `modifiedTime` of the version the sync last took to the Core. A change of the same version (a move,
     * a share) takes that document again with its parents now, without reading Drive's text again.
     */
    modifiedTime: timestamp("modified_time", { withTimezone: true }),
    /**
     * #254: when a cycle last asked the Core to take the node out, or the Core last answered a removal of it; it only
     * moves forward. A read that began before it does not stand for the read after it.
     */
    removedAt: timestamp("removed_at", { withTimezone: true }),
    /**
     * #254: the oldest removal asked of the Core that never answered: it may still reach the Core, after any read. While
     * it is there, each cycle reads again a node that is in place.
     */
    removalId: uuid("removal_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    check("drive_node_kind_check", sql`${table.kind} in ('shared_drive', 'folder', 'file')`),
    check(
      "drive_node_status_check",
      sql`${table.status} in ('pending', 'done', 'failed', 'skipped', 'removing', 'removed')`,
    ),
    check("drive_node_failure_check", sql`(${table.status} = 'failed') = (${table.failureCode} is not null)`),
    check(
      "drive_node_skip_check",
      sql`(${table.status} = 'skipped') = (${table.skipReason} is not null) and ${table.skipReason} in ('unsupported_type', 'too_large')`,
    ),
    check("drive_node_skipped_name_check", sql`${table.status} = 'skipped' or ${table.skippedName} is null`),
    unique("drive_node_connector_node_key").on(table.workspaceId, table.connectorId, table.nodeId),
    index("drive_node_pending_idx").on(table.workspaceId, table.connectorId, table.syncId, table.status),
    foreignKey({
      name: "drive_node_connector_fk",
      columns: [table.workspaceId, table.connectorId],
      foreignColumns: [connector.workspaceId, connector.id],
    }),
    foreignKey({
      name: "drive_node_upsert_fk",
      columns: [table.workspaceId, table.upsertId],
      foreignColumns: [documentUpsert.workspaceId, documentUpsert.id],
    }),
  ],
);

/**
 * #254: where a Google Drive connector's sync stands in Drive's changes (`changes.list`): one cursor for the account's
 * own changes, and one for each shared drive of a selected root the account is a member of, as in Dust. A cursor is
 * the page token of the next change to read; it belongs to the sync that took it, before its initial load read Drive.
 */
export const driveCursor = pgTable(
  "drive_cursor",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    connectorId: uuid("connector_id").notNull(),
    /** The sync that took the cursor. */
    syncId: uuid("sync_id").notNull(),
    /** The shared drive of the changes; null for the account's own, which `changes.list` gives without a `driveId`. */
    driveId: text("drive_id"),
    /** Drive's page token of the next change to read: never a credential. */
    pageToken: text("page_token").notNull(),
    /** When a cycle last read the cursor to its end, for the lag of the next. */
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    unique("drive_cursor_connector_drive_key")
      .on(table.workspaceId, table.connectorId, table.driveId)
      .nullsNotDistinct(),
    foreignKey({
      name: "drive_cursor_connector_fk",
      columns: [table.workspaceId, table.connectorId],
      foreignColumns: [connector.workspaceId, connector.id],
    }),
  ],
);

/**
 * #709: a file sent with a message of a Room, kept as it was sent, for the people of the Room to open and the agents
 * it calls to read. It never goes to the Core: it is not in the Library's search. The name is never logged.
 */
export const messageAttachment = pgTable(
  "message_attachment",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    /** The API's Room, bare (ADR-0013); the API's database holds the row. */
    roomId: uuid("room_id").notNull(),
    name: text("name").notNull(),
    kind: text("kind", {
      enum: ["png", "jpg", "gif", "webp", "pdf", "txt", "md", "csv", "docx", "pptx", "xlsx"],
    }).notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    /** The object of the file as it was sent. */
    blobKey: text("blob_key").notNull(),
    /** The API's user who sent it, bare. */
    uploadedBy: uuid("uploaded_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    check(
      "message_attachment_kind_check",
      sql`${table.kind} in ('png', 'jpg', 'gif', 'webp', 'pdf', 'txt', 'md', 'csv', 'docx', 'pptx', 'xlsx')`,
    ),
    index("message_attachment_room_idx").on(table.workspaceId, table.roomId),
  ],
);
