import { sql } from "drizzle-orm";
import { bigint, check, date, integer, jsonb, pgTable, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { workspace } from "../identity/index.ts";

/** #1319: what one data source keeps, as the Connectors (files) and the Core (text, chunks) summed it. */
export type SnapshotDataSource = {
  dataSourceId: string;
  files: number;
  fileBytes: number;
  documents: number;
  textBytes: number;
  chunks: number;
};

/**
 * #1319: what one Collection kept that day: the data sources it chose whole, and the documents and files under the
 * nodes it chose one by one, each document and each file once.
 */
export type SnapshotCollection = {
  collectionId: string;
  files: number;
  fileBytes: number;
  documents: number;
  textBytes: number;
  chunks: number;
};

/**
 * #1319: what a workspace keeps, measured once a day (UTC) by asking the Connectors and the Core (ADR-0147). Only ids
 * and numbers: never a name nor a text. One row per workspace and day; a day whose services did not answer has none,
 * and the day before stays the latest.
 */
export const storageSnapshot = pgTable(
  "storage_snapshot",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    /** The UTC day it measures, `YYYY-MM-DD`. */
    day: date({ mode: "string" }).notNull(),
    /** The files sent to the Library and not removed. */
    files: integer().notNull(),
    fileBytes: bigint("file_bytes", { mode: "number" }).notNull(),
    /** The attachments of the Rooms' messages. */
    attachments: integer().notNull(),
    attachmentBytes: bigint("attachment_bytes", { mode: "number" }).notNull(),
    /** The Core's active documents, their bytes of text and their chunks. */
    documents: integer().notNull(),
    textBytes: bigint("text_bytes", { mode: "number" }).notNull(),
    chunks: integer().notNull(),
    /** The same sums by data source, for the reading by Collection. */
    dataSources: jsonb("data_sources").$type<SnapshotDataSource[]>().notNull(),
    /** The sums of each active Collection of the day, by its items then. */
    collections: jsonb().$type<SnapshotCollection[]>().notNull(),
    /** When the services were asked; set from deps.clock. */
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    // One snapshot per workspace and day, whatever runs at once: the second insert of a day does nothing.
    unique("storage_snapshot_workspace_id_day_key").on(table.workspaceId, table.day),
    check(
      "storage_snapshot_counts_check",
      sql`${table.files} >= 0 and ${table.fileBytes} >= 0 and ${table.attachments} >= 0 and ${table.attachmentBytes} >= 0 and ${table.documents} >= 0 and ${table.textBytes} >= 0 and ${table.chunks} >= 0`,
    ),
  ],
);
