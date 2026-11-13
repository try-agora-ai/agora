import { foreignKey, index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { workspaceMember } from "../identity/index.ts";

/**
 * ADR-0124: a browser of the person that accepted notifications, as its push service gave it: where to deliver and the
 * keys that encrypt what goes. One row per browser; subscribing again with the same endpoint replaces its keys and
 * revives it. Turning it off, or the push service's answer that it is gone, marks it revoked: rows are never deleted
 * (ADR-0024).
 */
export const pushSubscription = pgTable(
  "push_subscription",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    userId: uuid("user_id").notNull(),
    endpoint: text().notNull(),
    p256dh: text().notNull(),
    auth: text().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    // Only a person of the workspace subscribes in it. Leaving the workspace keeps the row of workspace_member
    // (ADR-0024), so nothing cascades then: a push goes only to the active members of a Room, read after the commit.
    foreignKey({
      name: "push_subscription_workspace_member_fk",
      columns: [table.workspaceId, table.userId],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }).onDelete("cascade"),
    uniqueIndex("push_subscription_workspace_id_endpoint_key").on(table.workspaceId, table.endpoint),
    index("push_subscription_workspace_id_user_id_idx").on(table.workspaceId, table.userId),
  ],
);
