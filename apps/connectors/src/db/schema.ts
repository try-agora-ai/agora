import { sql } from "drizzle-orm";
import { bigint, check, index, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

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
    check(
      "document_upsert_finished_check",
      sql`(${table.status} = 'queued') = (${table.finishedAt} is null) and (${table.status} = 'failed') = (${table.failureCode} is not null)`,
    ),
  ],
);
