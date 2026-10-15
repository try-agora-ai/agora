import { RoomEventType } from "@agora/contracts";
import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { user, workspace, workspaceMember } from "../identity/index.ts";

export const room = pgTable(
  "room",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => user.id),
    // Set from deps.clock, not by the database default: the list orders by it and tests control it.
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    // ADR-0010: the seq of the Room's last event. appendEvent locks this row and increments it; mode "number"
    // because pg returns bigint as text, and "10" would sort before "9".
    lastSeq: bigint("last_seq", { mode: "number" }).notNull().default(0),
  },
  (table) => [
    // The target of room_member's composite foreign key: a member row always sits in its Room's workspace.
    unique("room_workspace_id_id_key").on(table.workspaceId, table.id),
  ],
);

export const roomMember = pgTable(
  "room_member",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    roomId: uuid("room_id").notNull(),
    userId: uuid("user_id").notNull(),
    role: text("role").notNull(),
    status: text("status").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    // Soft delete (the ADR of PR #135): a person leaving the Room keeps the row, marked `removed` with the date.
    removedAt: timestamp("removed_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "room_member_room_fk",
      columns: [table.workspaceId, table.roomId],
      foreignColumns: [room.workspaceId, room.id],
    }).onDelete("cascade"),
    // Only a person of the Room's workspace can be a member of it; removing the person from the workspace takes
    // them out of its Rooms (#10).
    foreignKey({
      name: "room_member_workspace_member_fk",
      columns: [table.workspaceId, table.userId],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }).onDelete("cascade"),
    // One active membership per person; the removed ones stay beside it as the record of who was in the Room.
    uniqueIndex("room_member_room_id_user_id_key")
      .on(table.roomId, table.userId)
      .where(sql`${table.status} = 'active'`),
    // The list of a person's Rooms starts from their memberships.
    index("room_member_workspace_id_user_id_idx").on(table.workspaceId, table.userId),
    check("room_member_role_check", sql`${table.role} in ('admin', 'member')`),
    // `removed` is the soft delete; later statuses are added with the issues that need them.
    check("room_member_status_check", sql`${table.status} in ('active', 'removed')`),
    check("room_member_removed_at_check", sql`(${table.status} = 'removed') = (${table.removedAt} is not null)`),
  ],
);

// The types come from the contract, so the database and the API never disagree on them.
const EVENT_TYPES = `(${RoomEventType.options.map((type) => `'${type}'`).join(", ")})`;

/**
 * The log of the Room. Only appendEvent writes here, and only inserts: a trigger in the migration refuses any
 * update or delete of an event.
 */
export const roomEvent = pgTable(
  "room_event",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    roomId: uuid("room_id").notNull(),
    seq: bigint("seq", { mode: "number" }).notNull(),
    eventId: uuid("event_id").notNull(),
    type: text("type").notNull(),
    authorType: text("author_type").notNull(),
    // A person's or an agent's id; empty only for an event of the Room itself (author_type = system).
    authorId: uuid("author_id"),
    payload: jsonb("payload").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    foreignKey({
      name: "room_event_room_fk",
      columns: [table.workspaceId, table.roomId],
      foreignColumns: [room.workspaceId, room.id],
    }),
    // ADR-0010: the database, not the code, guarantees one event per seq and per event_id in a Room. The first
    // also serves the reading of the log by seq.
    uniqueIndex("room_event_room_id_seq_key").on(table.roomId, table.seq),
    uniqueIndex("room_event_room_id_event_id_key").on(table.roomId, table.eventId),
    check("room_event_seq_check", sql`${table.seq} > 0`),
    check("room_event_type_check", sql`${table.type} in ${sql.raw(EVENT_TYPES)}`),
    check("room_event_author_type_check", sql`${table.authorType} in ('user', 'agent', 'system')`),
    check("room_event_author_id_check", sql`(${table.authorType} = 'system') = (${table.authorId} is null)`),
  ],
);
