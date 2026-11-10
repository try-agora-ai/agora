import { foreignKey, jsonb, pgTable, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { workspace } from "../identity/index.ts";
import { collection } from "../library/index.ts";

export type DigestReference = { kind: "added" | "superseded" | "withdrawn"; versionId: string };

/** ADR-0116: a digest pins derivative references, never text or evidence for another memory item. */
export const collectionMemoryDigest = pgTable(
  "collection_memory_digest",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id),
    collectionId: uuid("collection_id").notNull(),
    weekStart: timestamp("week_start", { withTimezone: true }).notNull(),
    entries: jsonb().$type<DigestReference[]>().notNull(),
    clearedAt: timestamp("cleared_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    unique("collection_memory_digest_week_key").on(t.workspaceId, t.collectionId, t.weekStart),
    foreignKey({ columns: [t.workspaceId, t.collectionId], foreignColumns: [collection.workspaceId, collection.id] }),
  ],
);
