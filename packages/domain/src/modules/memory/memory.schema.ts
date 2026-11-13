import type { MemoryItem } from "@agora/contracts";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { user, workspace } from "../identity/index.ts";
import { room } from "../rooms/index.ts";

/**
 * ADR-0110: an item of a Room's memory (`scope = 'room'`) or, from ADR-0111 on, of a person's (`personal`). One row is
 * one version: the text is never edited in place, a correction confirms a new row that `supersedes_id` the old one,
 * which closes in the same transaction. Two times: when it held in the world (`valid_from`, `valid_to`) and when the
 * system knew it (`recorded_at`, `superseded_at`). Nothing is deleted (ADR-0024): Delete permanently empties the text
 * of the whole chain and marks `content_erased_at`.
 */
export const memoryItem = pgTable(
  "memory_item",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    scope: text().notNull(),
    roomId: uuid("room_id"),
    /** ADR-0111: whose personal memory it is; `null` for a Room's. */
    ownerUserId: uuid("owner_user_id").references(() => user.id),
    kind: text().notNull(),
    statement: text().notNull(),
    rationale: text(),
    assigneeUserId: uuid("assignee_user_id").references(() => user.id),
    dueAt: timestamp("due_at", { withTimezone: true }),
    validFrom: timestamp("valid_from", { withTimezone: true }).notNull(),
    validTo: timestamp("valid_to", { withTimezone: true }),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull(),
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
    supersedesId: uuid("supersedes_id"),
    status: text().notNull(),
    /** Only a suggestion expires (ADR-0110, 7 days). */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    /** The messages of the Room it comes from; `mode: "number"`, as a seq. */
    sourceSeqs: bigint("source_seqs", { mode: "number" }).array().notNull(),
    sourceKind: text("source_kind").notNull(),
    /** The Collections an agent's answer drew on, inherited from its run; empty for a person's mark. */
    originCollectionIds: uuid("origin_collection_ids").array().notNull().default(sql`'{}'`),
    proposedByType: text("proposed_by_type").notNull(),
    proposedById: uuid("proposed_by_id"),
    admission: jsonb("admission").$type<NonNullable<MemoryItem["admission"]>>(),
    contestedBy: uuid("contested_by").references(() => user.id),
    contestedAt: timestamp("contested_at", { withTimezone: true }),
    contestedVersionId: uuid("contested_version_id"),
    reprocessRequestedAt: timestamp("reprocess_requested_at", { withTimezone: true }),
    conflictWithId: uuid("conflict_with_id"),
    runId: uuid("run_id"),
    confirmedBy: uuid("confirmed_by").references(() => user.id),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    retractedBy: uuid("retracted_by").references(() => user.id),
    retractedAt: timestamp("retracted_at", { withTimezone: true }),
    /** Launch pack: why it was taken out ("Undo" is `undo`) and a short note; on the item, never in the event. */
    retractedReason: text("retracted_reason"),
    retractedNote: text("retracted_note"),
    /** Only a suggestion of an agent has it. */
    confidence: doublePrecision(),
    /** The hash of the normalized statement, the exact dedupe; `null` once the text was deleted permanently. */
    statementHash: text("statement_hash"),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    contentErasedAt: timestamp("content_erased_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    unique("memory_item_workspace_id_id_key").on(table.workspaceId, table.id),
    foreignKey({
      name: "memory_item_room_fk",
      columns: [table.workspaceId, table.roomId],
      foreignColumns: [room.workspaceId, room.id],
    }),
    foreignKey({
      name: "memory_item_supersedes_fk",
      columns: [table.workspaceId, table.supersedesId],
      foreignColumns: [table.workspaceId, table.id],
    }),
    // The panel and, later, the prompt's index: the live items of a Room.
    index("memory_item_room_live_idx")
      .on(table.workspaceId, table.roomId, table.status)
      .where(sql`${table.status} in ('suggested', 'active', 'suspended', 'conflicted')`),
    // ADR-0110: the exact dedupe is the database's, not the code's: the same statement live twice in a Room is refused.
    uniqueIndex("memory_item_room_id_statement_hash_key")
      .on(table.roomId, table.statementHash)
      .where(
        sql`${table.status} in ('suggested', 'active', 'suspended', 'conflicted') and ${table.roomId} is not null`,
      ),
    // ADR-0110: the chain is linear: an item is replaced once.
    uniqueIndex("memory_item_supersedes_id_key").on(table.supersedesId).where(sql`${table.supersedesId} is not null`),
    check("memory_item_scope_check", sql`${table.scope} in ('room', 'personal')`),
    check("memory_item_room_scope_check", sql`(${table.scope} = 'room') = (${table.roomId} is not null)`),
    check("memory_item_personal_scope_check", sql`(${table.scope} = 'personal') = (${table.ownerUserId} is not null)`),
    check(
      "memory_item_kind_check",
      sql`${table.kind} in ('decision', 'commitment', 'fact', 'open_question', 'preference')`,
    ),
    // ADR-0110: a preference is personal only, never a Room's.
    check("memory_item_room_kind_check", sql`${table.scope} <> 'room' or ${table.kind} <> 'preference'`),
    check(
      "memory_item_status_check",
      sql`${table.status} in ('suggested', 'active', 'superseded', 'retracted', 'declined', 'expired', 'suspended', 'conflicted')`,
    ),
    check("memory_item_source_kind_check", sql`${table.sourceKind} in ('person_message', 'agent_answer', 'manual')`),
    check("memory_item_proposed_by_type_check", sql`${table.proposedByType} in ('user', 'agent', 'system')`),
    // ADR-0116: legacy human confirmations stay; the system must supply verifiable admission provenance.
    check(
      "memory_item_active_confirmed_check",
      sql`${table.status} not in ('active', 'suspended', 'conflicted') or (${table.confirmedBy} is not null and ${table.confirmedAt} is not null) or ${table.proposedByType} = 'system'`,
    ),
    check(
      "memory_item_system_author_check",
      sql`(${table.proposedByType} = 'system') = (${table.proposedById} is null)`,
    ),
    check(
      "memory_item_system_admission_check",
      sql`${table.proposedByType} <> 'system' or (
      ${table.scope} = 'room' and ${table.confirmedBy} is null and ${table.confirmedAt} is null and (
        ${table.contentErasedAt} is not null or (
          ${table.admission} is not null and coalesce(${table.admission}->>'verdict' = 'supported', false)
          and coalesce(jsonb_typeof(${table.admission}->'evidence') = 'array', false)
          and coalesce(jsonb_array_length(${table.admission}->'evidence') > 0, false)
          and jsonb_array_length(jsonb_path_query_array(${table.admission}, '$.evidence[*] ? (@.quote != "" && @.seq > 0 && @.start >= 0 && @.end > @.start && (@.author.type == "user" || @.author.type == "agent") && @.author.id != "" && @.assertedAt != "")')) = jsonb_array_length(${table.admission}->'evidence')
          and coalesce(length(${table.admission}->>'validatedAt'), 0) > 0
          and coalesce(length(${table.admission}->'extractor'->>'model'), 0) > 0
          and coalesce(length(${table.admission}->'extractor'->>'version'), 0) > 0
          and coalesce(length(${table.admission}->'extractor'->>'configuration'), 0) > 0
          and coalesce(length(${table.admission}->'verifier'->>'model'), 0) > 0
          and coalesce(length(${table.admission}->'verifier'->>'version'), 0) > 0
          and coalesce(length(${table.admission}->'verifier'->>'configuration'), 0) > 0
          and cardinality(${table.sourceSeqs}) > 0
        )
      ))`,
    ),
    check(
      "memory_item_suspension_check",
      sql`${table.status} <> 'suspended' or (
      ${table.contestedBy} is not null and ${table.contestedAt} is not null and ${table.reprocessRequestedAt} is not null)`,
    ),
    foreignKey({
      name: "memory_item_conflict_fk",
      columns: [table.workspaceId, table.conflictWithId],
      foreignColumns: [table.workspaceId, table.id],
    }),
    foreignKey({
      name: "memory_item_contested_version_fk",
      columns: [table.workspaceId, table.contestedVersionId],
      foreignColumns: [table.workspaceId, table.id],
    }),
    check(
      "memory_item_superseded_at_check",
      sql`(${table.status} = 'superseded') = (${table.supersededAt} is not null)`,
    ),
    check(
      "memory_item_retracted_check",
      sql`(${table.status} = 'retracted') = (${table.retractedAt} is not null and ${table.retractedBy} is not null)`,
    ),
    check(
      "memory_item_retracted_reason_check",
      sql`${table.retractedReason} is null or (${table.retractedReason} in ('undo', 'outdated', 'wrong', 'other') and ${table.retractedAt} is not null)`,
    ),
    check("memory_item_retracted_note_length_check", sql`char_length(${table.retractedNote}) <= 280`),
    check("memory_item_statement_length_check", sql`char_length(${table.statement}) <= 280`),
    check("memory_item_rationale_length_check", sql`char_length(${table.rationale}) <= 500`),
    // Deleted permanently: no text and no hash left; a kept item always has its hash.
    check(
      "memory_item_erased_check",
      sql`case when ${table.contentErasedAt} is null then ${table.statementHash} is not null
        else ${table.statement} = '' and ${table.rationale} is null and ${table.statementHash} is null end`,
    ),
  ],
);

/** ADR-0116: metadata only; model output is never retained in a maintenance journal. */
export const roomMemoryMaintenance = pgTable(
  "room_memory_maintenance",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    roomId: uuid("room_id").notNull(),
    processedThroughSeq: bigint("processed_through_seq", { mode: "number" }).notNull(),
    pendingSources: jsonb("pending_sources").$type<Array<{ seqs: number[]; attempts: number }>>().notNull().default([]),
    hygieneAt: timestamp("hygiene_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    unique("room_memory_maintenance_room_key").on(table.workspaceId, table.roomId),
    foreignKey({
      name: "room_memory_maintenance_room_fk",
      columns: [table.workspaceId, table.roomId],
      foreignColumns: [room.workspaceId, room.id],
    }),
    check("room_memory_maintenance_cursor_check", sql`${table.processedThroughSeq} >= 0`),
  ],
);

/** ADR-0116: coverage and both derived texts are published atomically; old content is emptied by UPDATE. */
export const roomSummary = pgTable(
  "room_summary",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    roomId: uuid("room_id").notNull(),
    complete: boolean().notNull().default(true),
    messageOffset: integer("message_offset").notNull().default(0),
    throughSeq: bigint("through_seq", { mode: "number" }).notNull(),
    increment: bigint("increment", { mode: "number" }).notNull(),
    summary: text().notNull(),
    record: text().notNull(),
    sourceSeqs: bigint("source_seqs", { mode: "number" }).array().notNull(),
    memoryState: text("memory_state").notNull(),
    invalidatedAt: timestamp("invalidated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    unique("room_summary_workspace_id_id_key").on(table.workspaceId, table.id),
    unique("room_summary_increment_key").on(table.workspaceId, table.roomId, table.increment),
    foreignKey({
      name: "room_summary_room_fk",
      columns: [table.workspaceId, table.roomId],
      foreignColumns: [room.workspaceId, room.id],
    }),
    check("room_summary_limits_check", sql`length(${table.summary}) <= 6000 and length(${table.record}) <= 7800`),
    check("room_summary_cursor_check", sql`${table.throughSeq} > 0 and ${table.increment} > 0`),
  ],
);
