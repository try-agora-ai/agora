import { sql } from "drizzle-orm";
import { check, foreignKey, index, pgTable, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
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
  },
  (table) => [
    foreignKey({
      name: "room_member_room_fk",
      columns: [table.workspaceId, table.roomId],
      foreignColumns: [room.workspaceId, room.id],
    }).onDelete("cascade"),
    // Only a person of the Room's workspace can be a member of it.
    foreignKey({
      name: "room_member_workspace_member_fk",
      columns: [table.workspaceId, table.userId],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    uniqueIndex("room_member_room_id_user_id_key").on(table.roomId, table.userId),
    // The list of a person's Rooms starts from their memberships.
    index("room_member_workspace_id_user_id_idx").on(table.workspaceId, table.userId),
    check("room_member_role_check", sql`${table.role} in ('admin', 'member')`),
    // Only `active` exists for now (#11); later statuses are added with the issues that need them.
    check("room_member_status_check", sql`${table.status} in ('active')`),
  ],
);
