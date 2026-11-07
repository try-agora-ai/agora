import { sql } from "drizzle-orm";
import { check, foreignKey, pgTable, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { workspace, workspaceMember } from "../identity/index.ts";

/**
 * #997 (ADR-0109): an email domain of the company in the workspace's Security, proved by the TXT record carrying its
 * `token`. Pending while `verified_at` is null. Removing marks the row (ADR-0024) and gives the domain back; adding it
 * again inserts a new one, with a new token.
 */
export const workspaceDomain = pgTable(
  "workspace_domain",
  // Stryker disable next-line ObjectLiteral: An empty column shape makes Drizzle read undefined.name in its index builder when the schema loads, before any test runs; checked for this table in #997 (TypeError, no tests run), as in #951.
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    /** Lowercase, as the contract reads it: `acme.com`. */
    domain: text().notNull(),
    /** Random per domain; the TXT record's value carries it. Not a secret: anyone can read it in the DNS. */
    token: text().notNull(),
    addedBy: uuid("added_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    status: text().notNull(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
  },
  (table) => [
    unique("workspace_domain_workspace_id_id_key").on(table.workspaceId, table.id),
    // A domain once among the workspace's active ones.
    uniqueIndex("workspace_domain_workspace_id_domain_active_key")
      .on(table.workspaceId, table.domain)
      .where(sql`${table.status} = 'active'`),
    // ADR-0109: a verified domain is one workspace's only; the second verification is refused here, under concurrency too.
    uniqueIndex("workspace_domain_domain_verified_key")
      .on(table.domain)
      .where(sql`${table.status} = 'active' and ${table.verifiedAt} is not null`),
    // The person who added it; their workspace row is kept when they leave (ADR-0024).
    foreignKey({
      name: "workspace_domain_added_by_fk",
      columns: [table.workspaceId, table.addedBy],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    check("workspace_domain_status_check", sql`${table.status} in ('active', 'removed')`),
    check("workspace_domain_removed_at_check", sql`(${table.status} = 'removed') = (${table.removedAt} is not null)`),
  ],
);
