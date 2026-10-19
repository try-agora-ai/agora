import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

// The tables of the Connectors' own database, `agora_connectors` (ADR-0004). No other service reads them.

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
    /** Why it failed, as a code: never the Core's message, which may quote the document. */
    failureCode: text("failure_code"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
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
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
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
