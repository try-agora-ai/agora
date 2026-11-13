import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { agent } from "../agents/index.ts";
import { workspace, workspaceMember } from "../identity/index.ts";
import { room } from "../rooms/index.ts";

/**
 * ADR-0117: a Routine, an agent's request sent to a Room on a schedule (`cron` in `timezone`) or when its webhook is
 * called, in the name of whoever created it. The webhook's token is kept only as its SHA-256 (`webhook_token_hash`).
 * `status`: `active`, `paused` (by a person, `manual`, or by itself after failing in a row, `failing`) or `deleted`,
 * which keeps the row and its firings (ADR-0024).
 */
export const routine = pgTable(
  "routine",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id),
    name: text("name").notNull(),
    agentId: uuid("agent_id").notNull(),
    roomId: uuid("room_id").notNull(),
    instructions: text("instructions").notNull(),
    triggerType: text("trigger_type").notNull(),
    cron: text("cron"),
    timezone: text("timezone"),
    webhookTokenHash: text("webhook_token_hash"),
    status: text("status").notNull(),
    pausedReason: text("paused_reason"),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    /** When a person last resumed it: its failures in a row are counted from then on. */
    resumedAt: timestamp("resumed_at", { withTimezone: true }),
  },
  (table) => [
    unique("routine_workspace_id_id_key").on(table.workspaceId, table.id),
    foreignKey({
      name: "routine_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agent.workspaceId, agent.id],
    }),
    foreignKey({
      name: "routine_room_fk",
      columns: [table.workspaceId, table.roomId],
      foreignColumns: [room.workspaceId, room.id],
    }),
    foreignKey({
      name: "routine_created_by_fk",
      columns: [table.workspaceId, table.createdBy],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    uniqueIndex("routine_webhook_token_hash_key").on(table.webhookTokenHash),
    index("routine_workspace_id_created_at_idx").on(table.workspaceId, table.createdAt),
    check("routine_trigger_type_check", sql`${table.triggerType} in ('schedule', 'webhook')`),
    check(
      "routine_trigger_shape_check",
      sql`(${table.triggerType} = 'schedule' and ${table.cron} is not null and ${table.timezone} is not null) or (${table.triggerType} = 'webhook' and ${table.cron} is null)`,
    ),
    check("routine_status_check", sql`${table.status} in ('active', 'paused', 'deleted')`),
    check(
      "routine_paused_reason_check",
      sql`(${table.status} = 'paused') = (${table.pausedReason} is not null) and (${table.pausedReason} is null or ${table.pausedReason} in ('manual', 'failing'))`,
    ),
    check("routine_deleted_at_check", sql`(${table.status} = 'deleted') = (${table.deletedAt} is not null)`),
  ],
);

/**
 * ADR-0117: each time a Routine fired, by its schedule, its webhook or "Run now". `dedupe_key` makes a firing happen
 * once: the schedule's workflow id, the webhook's `Idempotency-Key`, or the client's `eventId`. `requested`: the
 * message is in the Room at `room_seq`, and the agent's run was asked for with it; `refused`: nothing was sent, and
 * `reason` says why.
 */
export const routineFiring = pgTable(
  "routine_firing",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    routineId: uuid("routine_id").notNull(),
    trigger: text("trigger").notNull(),
    dedupeKey: text("dedupe_key").notNull(),
    status: text("status").notNull(),
    reason: text("reason"),
    roomSeq: bigint("room_seq", { mode: "number" }),
    firedBy: uuid("fired_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    foreignKey({
      name: "routine_firing_routine_fk",
      columns: [table.workspaceId, table.routineId],
      foreignColumns: [routine.workspaceId, routine.id],
    }),
    uniqueIndex("routine_firing_routine_id_dedupe_key_key").on(table.routineId, table.dedupeKey),
    index("routine_firing_routine_id_created_at_idx").on(table.routineId, table.createdAt),
    check("routine_firing_trigger_check", sql`${table.trigger} in ('schedule', 'webhook', 'manual')`),
    check("routine_firing_status_check", sql`${table.status} in ('requested', 'refused')`),
    check(
      "routine_firing_outcome_check",
      sql`(${table.status} = 'requested' and ${table.roomSeq} is not null) or (${table.status} = 'refused' and ${table.reason} is not null)`,
    ),
  ],
);
