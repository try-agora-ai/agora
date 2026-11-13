import { sql } from "drizzle-orm";
import { bigint, check, foreignKey, index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { agent } from "../agents/index.ts";
import { workspaceMember } from "../identity/index.ts";
import { room } from "../rooms/index.ts";

/**
 * Launch pack: a person's private rating of an agent's reply, one row per reply and person, changed in place. It is
 * not a Room event: the Room never sees it, and withdrawing sets `rating` to null instead of deleting (ADR-0024). The
 * correction (`reason`, `note`) is the person's own text: it never goes to logs nor telemetry. `correction_seq` is the
 * message "Redo" posted in the Room, the person's message the memory maintainer reads as evidence (ADR-0116).
 */
export const replyRating = pgTable(
  "reply_rating",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    roomId: uuid("room_id").notNull(),
    messageSeq: bigint("message_seq", { mode: "number" }).notNull(),
    agentId: uuid("agent_id").notNull(),
    userId: uuid("user_id").notNull(),
    rating: text("rating"),
    reason: text("reason"),
    note: text("note"),
    correctionSeq: bigint("correction_seq", { mode: "number" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    foreignKey({
      name: "reply_rating_room_fk",
      columns: [table.workspaceId, table.roomId],
      foreignColumns: [room.workspaceId, room.id],
    }),
    foreignKey({
      name: "reply_rating_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agent.workspaceId, agent.id],
    }),
    foreignKey({
      name: "reply_rating_user_fk",
      columns: [table.workspaceId, table.userId],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    // One rating per reply and person; changing it updates the row.
    uniqueIndex("reply_rating_room_id_message_seq_user_id_key").on(table.roomId, table.messageSeq, table.userId),
    // The counts of an agent's page.
    index("reply_rating_workspace_id_agent_id_idx").on(table.workspaceId, table.agentId),
    check("reply_rating_rating_check", sql`${table.rating} is null or ${table.rating} in ('up', 'down')`),
    check(
      "reply_rating_reason_check",
      sql`${table.reason} is null or (${table.reason} in ('wrong_facts', 'missed_context', 'tone', 'other') and ${table.rating} = 'down')`,
    ),
    check(
      "reply_rating_note_check",
      sql`${table.note} is null or (${table.rating} = 'down' and char_length(${table.note}) <= 500)`,
    ),
  ],
);
