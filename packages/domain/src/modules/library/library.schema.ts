import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  type PgTableExtraConfigValue,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { agent, agentVersion } from "../agents/index.ts";
import { workspace, workspaceMember } from "../identity/index.ts";
import { room } from "../rooms/index.ts";

/**
 * A Collection (glossary): content chosen from the data sources of the workspace, the unit of permission (#245). Only
 * the choice lives here; the content stays in the Core, which applies "descends from" at each search (DEC-053), so a
 * page created later inside a chosen node enters on its own. Removing marks the row and keeps it (ADR-0024).
 */
export const collection = pgTable(
  "collection",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text().notNull().default(""),
    audience: text().notNull().default("restricted"),
    // #946: the workspace's Company, which stays open and keeps its name for as long as the workspace exists.
    isCompany: boolean("is_company").notNull().default(false),
    createdBy: uuid("created_by").notNull(),
    // Set from deps.clock, not by the database default: tests control it.
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    status: text("status").notNull(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
  },
  (table) => [
    // The target of the composite foreign keys of the items and the grants. The audit entries have none (ADR-0045).
    unique("collection_workspace_id_id_key").on(table.workspaceId, table.id),
    foreignKey({
      name: "collection_created_by_fk",
      columns: [table.workspaceId, table.createdBy],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    // Unique among the active Collections of the workspace, in any case; a removed one gives its name back.
    uniqueIndex("collection_workspace_id_name_active_key")
      .on(table.workspaceId, sql`lower(${table.name})`)
      .where(sql`${table.status} = 'active'`),
    // #946: at most one Company among the active Collections of a workspace.
    uniqueIndex("collection_workspace_id_company_active_key")
      .on(table.workspaceId)
      .where(sql`${table.isCompany} and ${table.status} = 'active'`),
    check("collection_company_open_check", sql`not ${table.isCompany} or ${table.audience} = 'open'`),
    check("collection_audience_check", sql`${table.audience} in ('open', 'restricted')`),
    check("collection_status_check", sql`${table.status} in ('active', 'removed')`),
    check("collection_removed_at_check", sql`(${table.status} = 'removed') = (${table.removedAt} is not null)`),
  ],
);

/**
 * One choice of a Collection: a whole data source (`node_id` null) or a node of it, with everything that descends from
 * it. The title is the one the Core had when it was chosen, kept so the Collection reads without asking the Core.
 * Changing the items marks the ones taken out and inserts the new ones (ADR-0024).
 */
export const collectionItem = pgTable(
  "collection_item",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    collectionId: uuid("collection_id").notNull(),
    /** The data source's id in the Core, bare (ADR-0013); the Core's own database holds the row. */
    dataSourceId: uuid("data_source_id").notNull(),
    /** The node's id in the Core (the id of the page or file at the source); null for the whole data source. */
    nodeId: text("node_id"),
    title: text("title").notNull(),
    /** The node's type as the Core names it (`notion_page`, `folder`); null for the whole data source. */
    nodeKind: text("node_kind"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    status: text("status").notNull(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "collection_item_collection_fk",
      columns: [table.workspaceId, table.collectionId],
      foreignColumns: [collection.workspaceId, collection.id],
    }),
    // A node, or the whole data source, is chosen once in a Collection while active.
    uniqueIndex("collection_item_collection_id_node_active_key")
      .on(table.collectionId, table.dataSourceId, sql`coalesce(${table.nodeId}, '')`)
      .where(sql`${table.status} = 'active'`),
    index("collection_item_workspace_id_collection_id_idx").on(table.workspaceId, table.collectionId),
    check("collection_item_status_check", sql`${table.status} in ('active', 'removed')`),
    check("collection_item_removed_at_check", sql`(${table.status} = 'removed') = (${table.removedAt} is not null)`),
    check("collection_item_node_kind_check", sql`(${table.nodeId} is null) = (${table.nodeKind} is null)`),
  ],
);

/**
 * A group (glossary, ADR-0105): people of the workspace an Owner names together to give them access to Collections at
 * once. Groups serve only Collections: they never enter Rooms. Removing marks the row (ADR-0024).
 */
export const workspaceGroup = pgTable(
  "workspace_group",
  // Stryker disable next-line ObjectLiteral: An empty column shape makes Drizzle read undefined.name in its index builder when the schema loads, before any test runs; checked for this table in #951 (TypeError, no tests run), as in #905.
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    name: text().notNull(),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    status: text().notNull(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
  },
  (table) => [
    unique("workspace_group_workspace_id_id_key").on(table.workspaceId, table.id),
    foreignKey({
      name: "workspace_group_created_by_fk",
      columns: [table.workspaceId, table.createdBy],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    // Unique among the active groups of the workspace, in any case; a removed one gives its name back.
    uniqueIndex("workspace_group_workspace_id_name_active_key")
      .on(table.workspaceId, sql`lower(${table.name})`)
      .where(sql`${table.status} = 'active'`),
    check("workspace_group_status_check", sql`${table.status} in ('active', 'removed')`),
    check("workspace_group_removed_at_check", sql`(${table.status} = 'removed') = (${table.removedAt} is not null)`),
  ],
);

/** A person in a group (ADR-0105). Taking them out marks the row (ADR-0024); adding again inserts a new one. */
export const workspaceGroupMember = pgTable(
  "workspace_group_member",
  // Stryker disable next-line ObjectLiteral: An empty column shape makes Drizzle read undefined.name in its index builder when the schema loads, before any test runs; checked for this table in #951 (TypeError, no tests run), as in #905.
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    groupId: uuid("group_id").notNull(),
    userId: uuid("user_id").notNull(),
    addedBy: uuid("added_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    status: text().notNull(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "workspace_group_member_group_fk",
      columns: [table.workspaceId, table.groupId],
      foreignColumns: [workspaceGroup.workspaceId, workspaceGroup.id],
    }),
    foreignKey({
      name: "workspace_group_member_user_fk",
      columns: [table.workspaceId, table.userId],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    foreignKey({
      name: "workspace_group_member_added_by_fk",
      columns: [table.workspaceId, table.addedBy],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    uniqueIndex("workspace_group_member_group_id_user_id_active_key")
      .on(table.groupId, table.userId)
      .where(sql`${table.status} = 'active'`),
    check("workspace_group_member_status_check", sql`${table.status} in ('active', 'removed')`),
    check(
      "workspace_group_member_removed_at_check",
      sql`(${table.status} = 'removed') = (${table.removedAt} is not null)`,
    ),
  ],
);

/**
 * A group's grant to a Collection (ADR-0105): every person in the group holds a derived `collection_grant` with the
 * same role while both are active. Revoking marks the row (ADR-0024).
 */
export const collectionGroupGrant = pgTable(
  "collection_group_grant",
  // Stryker disable next-line ObjectLiteral: An empty column shape makes Drizzle read undefined.name in its index builder when the schema loads, before any test runs; checked for this table in #951 (TypeError, no tests run), as in #905.
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    collectionId: uuid("collection_id").notNull(),
    groupId: uuid("group_id").notNull(),
    grantedBy: uuid("granted_by").notNull(),
    role: text().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    status: text().notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "collection_group_grant_collection_fk",
      columns: [table.workspaceId, table.collectionId],
      foreignColumns: [collection.workspaceId, collection.id],
    }),
    foreignKey({
      name: "collection_group_grant_group_fk",
      columns: [table.workspaceId, table.groupId],
      foreignColumns: [workspaceGroup.workspaceId, workspaceGroup.id],
    }),
    foreignKey({
      name: "collection_group_grant_granted_by_fk",
      columns: [table.workspaceId, table.grantedBy],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    uniqueIndex("collection_group_grant_collection_id_group_id_active_key")
      .on(table.collectionId, table.groupId)
      .where(sql`${table.status} = 'active'`),
    check("collection_group_grant_role_check", sql`${table.role} in ('reader', 'maintainer')`),
    check("collection_group_grant_status_check", sql`${table.status} in ('active', 'revoked')`),
    check(
      "collection_group_grant_revoked_at_check",
      sql`(${table.status} = 'revoked') = (${table.revokedAt} is not null)`,
    ),
  ],
);

/**
 * A group an Owner chose for a Governance option (#996): "Who can create agents" (`agents`) or "Who can create Skills"
 * (`skills`), when the option is `groups`. Taking the group out of the option marks the row (ADR-0024); a removed group
 * stops counting at once, because every read joins the active `workspace_group`.
 */
export const governanceGroup = pgTable(
  "governance_group",
  // Stryker disable next-line ObjectLiteral: An empty column shape makes Drizzle read undefined.name in its index builder when the schema loads, before any test runs, as for workspace_group (#951).
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    subject: text().notNull(),
    groupId: uuid("group_id").notNull(),
    chosenBy: uuid("chosen_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    status: text().notNull(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "governance_group_group_fk",
      columns: [table.workspaceId, table.groupId],
      foreignColumns: [workspaceGroup.workspaceId, workspaceGroup.id],
    }),
    foreignKey({
      name: "governance_group_chosen_by_fk",
      columns: [table.workspaceId, table.chosenBy],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    uniqueIndex("governance_group_workspace_id_subject_group_id_active_key")
      .on(table.workspaceId, table.subject, table.groupId)
      .where(sql`${table.status} = 'active'`),
    check("governance_group_subject_check", sql`${table.subject} in ('agents', 'skills')`),
    check("governance_group_status_check", sql`${table.status} in ('active', 'removed')`),
    check("governance_group_removed_at_check", sql`(${table.status} = 'removed') = (${table.removedAt} is not null)`),
  ],
);

/**
 * A grant (glossary): a person has access to a Collection, given by an Owner or maintainer to the person (`group_id`
 * null) or derived from a group's grant while the person is in the group (ADR-0105). Named `collection_grant` because `grant` is a reserved word of SQL. Revoking marks the row (ADR-0024), and
 * granting again inserts a new one, so the table keeps who had access to what, and from when to when.
 */
export const collectionGrant = pgTable(
  "collection_grant",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    collectionId: uuid("collection_id").notNull(),
    userId: uuid("user_id").notNull(),
    // ADR-0105: the group whose grant this row derives from; null for a grant given to the person.
    groupId: uuid("group_id"),
    grantedBy: uuid("granted_by").notNull(),
    role: text().notNull().default("reader"),
    // When it was granted; set from deps.clock.
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    status: text("status").notNull(),
    revokedBy: uuid("revoked_by"),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "collection_grant_collection_fk",
      columns: [table.workspaceId, table.collectionId],
      foreignColumns: [collection.workspaceId, collection.id],
    }),
    // Only a person of the workspace holds a grant to its Collections; the row stays when they leave (ADR-0024).
    foreignKey({
      name: "collection_grant_user_fk",
      columns: [table.workspaceId, table.userId],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    foreignKey({
      name: "collection_grant_granted_by_fk",
      columns: [table.workspaceId, table.grantedBy],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    foreignKey({
      name: "collection_grant_revoked_by_fk",
      columns: [table.workspaceId, table.revokedBy],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    foreignKey({
      name: "collection_grant_group_fk",
      columns: [table.workspaceId, table.groupId],
      foreignColumns: [workspaceGroup.workspaceId, workspaceGroup.id],
    }),
    // One active grant per person and Collection given to the person, and one per group: granting twice at the same
    // time leaves one, and losing one never takes the other (ADR-0105).
    uniqueIndex("collection_grant_collection_id_user_id_active_key")
      .on(table.collectionId, table.userId)
      .where(sql`${table.status} = 'active' and ${table.groupId} is null`),
    uniqueIndex("collection_grant_collection_id_user_id_group_id_active_key")
      .on(table.collectionId, table.userId, table.groupId)
      .where(sql`${table.status} = 'active' and ${table.groupId} is not null`),
    // The Collections a person sees: their active grants.
    index("collection_grant_workspace_id_user_id_idx")
      .on(table.workspaceId, table.userId)
      .where(sql`${table.status} = 'active'`),
    // A change of group revokes or re-roles the active grants it derived, by workspace and group (ADR-0105).
    index("collection_grant_workspace_id_group_id_idx")
      .on(table.workspaceId, table.groupId)
      .where(sql`${table.status} = 'active' and ${table.groupId} is not null`),
    check("collection_grant_role_check", sql`${table.role} in ('reader', 'maintainer')`),
    check("collection_grant_status_check", sql`${table.status} in ('active', 'revoked')`),
    check("collection_grant_revoked_at_check", sql`(${table.status} = 'revoked') = (${table.revokedAt} is not null)`),
    check("collection_grant_revoked_by_check", sql`(${table.revokedAt} is null) = (${table.revokedBy} is null)`),
  ],
);

/**
 * A Connection (glossary): the workspace's link to a source (#246). `files` holds the files the Owners send, one per
 * workspace, created on the first file; `notion` and `google_drive` come with their own issues (#251, #253). Each one
 * has its data source in the Core, created by an idempotent call outside the transaction that creates the row, so
 * `data_source_id` is null until that call answered. Removing marks the row (ADR-0024). #382: `mcp` is the link of a
 * Tool to a remote MCP server (ADR-0063), with the account the Owner named and the token in the vault, and no data
 * source. #911: `collection_folder` holds the files sent straight to one Collection (`collection_id`), one per
 * Collection; its data source is never listed nor chosen for another Collection.
 */
export const connection = pgTable(
  "connection",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    name: text("name").notNull(),
    /** The data source's id in the Core, bare (ADR-0013); the Core's own database holds the row. */
    dataSourceId: uuid("data_source_id"),
    // Set from deps.clock, not by the database default: tests control it.
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    status: text("status").notNull(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    // A source connected by OAuth (#247): who connected it and when, the account at the provider that authorized,
    // and the credential in the vault, which alone holds the tokens. Null for the Connection of the files.
    connectedBy: uuid("connected_by"),
    connectedAt: timestamp("connected_at", { withTimezone: true }),
    accountId: text("account_id"),
    accountName: text("account_name"),
    accountEmail: text("account_email"),
    /** The credential's id in the vault, bare (ADR-0013); the vault's own database holds the row. */
    credentialId: uuid("credential_id"),
    /**
     * The vault's authorization whose account and person the row shows (#255): the grant of the last reconnection
     * recorded, so an older one answering late does not write over a newer. Null until the first reconnection.
     */
    credentialGrant: bigint("credential_grant", { mode: "number" }),
    /**
     * A reconnection changed the account and the Connectors have not confirmed they load the Connection again (#255):
     * set in the transaction that records the new account, compared with the one the row showed under its lock, and
     * cleared only by the confirmation of the reconnection still recorded, so no lost, repeated or late word skips it.
     */
    fullLoadPending: boolean("full_load_pending").notNull().default(false),
    /**
     * #384: the grant whose token a Tool's MCP server refused (401 or 403) during a run: while the Connection still
     * holds it, the Connection "Needs reconnecting" and its Tool applies in no Room. A new token moves the grant on
     * (`credential_grant`), which clears it without a write of its own, and a refusal of an older token, heard late,
     * marks nothing.
     */
    needsReconnectingGrant: bigint("needs_reconnecting_grant", { mode: "number" }),
    /**
     * #405: when the server first refused the token of `needs_reconnecting_grant`, the day the screens show; written
     * with it, and read only while the Connection still holds that grant. Null for a refusal recorded before #405.
     */
    needsReconnectingSince: timestamp("needs_reconnecting_since", { withTimezone: true }),
    /** #911: the Collection whose folder this is; set only for `collection_folder`. */
    collectionId: uuid("collection_id"),
  },
  (table) => [
    // The target of the composite foreign key of an OAuth state that reconnects the Connection (#255).
    unique("connection_workspace_id_id_key").on(table.workspaceId, table.id),
    foreignKey({
      name: "connection_collection_fk",
      columns: [table.workspaceId, table.collectionId],
      foreignColumns: [collection.workspaceId, collection.id],
    }),
    check(
      "connection_collection_check",
      sql`(${table.kind} = 'collection_folder') = (${table.collectionId} is not null)`,
    ),
    // One active folder per Collection: two first files sent to it at the same time create one (#911).
    uniqueIndex("connection_collection_id_folder_active_key")
      .on(table.collectionId)
      .where(sql`${table.kind} = 'collection_folder' and ${table.status} = 'active'`),
    foreignKey({
      name: "connection_connected_by_fk",
      columns: [table.workspaceId, table.connectedBy],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    // Notion, Drive and an MCP server are connected by a person, with an account and a credential, all four or none of
    // them, as the lists read them; the files are sent, not connected, and have none.
    check(
      "connection_oauth_check",
      sql`case when ${table.kind} in ('files', 'collection_folder') then ${table.connectedBy} is null and ${table.connectedAt} is null and ${table.accountId} is null and ${table.credentialId} is null else ${table.connectedBy} is not null and ${table.connectedAt} is not null and ${table.accountId} is not null and ${table.credentialId} is not null end`,
    ),
    // One active Connection of the files per workspace: two first files sent at the same time create one (#246).
    uniqueIndex("connection_workspace_id_files_active_key")
      .on(table.workspaceId)
      .where(sql`${table.kind} = 'files' and ${table.status} = 'active'`),
    check(
      "connection_kind_check",
      sql`${table.kind} in ('files', 'collection_folder', 'notion', 'google_drive', 'mcp')`,
    ),
    check("connection_status_check", sql`${table.status} in ('active', 'removed')`),
    check("connection_removed_at_check", sql`(${table.status} = 'removed') = (${table.removedAt} is not null)`),
  ],
);

/**
 * A Tool (glossary, #382): an MCP server an Owner bound to the workspace with a shared account, through its Connection
 * (`kind = 'mcp'`), which holds who connected it, the account and the credential. The audience is the whole workspace
 * (`audience_collection_id` null) or one Collection of it (P6): the composite foreign key keeps it in the workspace.
 * Retiring marks the row (ADR-0024), and its Connection with it.
 */
export const tool = pgTable(
  "tool",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    connectionId: uuid("connection_id").notNull(),
    name: text("name").notNull(),
    /** The server's address as the Owner gave it, checked to be `https` on a public address (ADR-0063). */
    serverUrl: text("server_url").notNull(),
    audienceCollectionId: uuid("audience_collection_id"),
    // Set from deps.clock, not by the database default: tests control it.
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    status: text("status").notNull(),
    retiredBy: uuid("retired_by"),
    retiredAt: timestamp("retired_at", { withTimezone: true }),
    /**
     * #642 (ADR-0077): how the Tool's account was connected: a pasted API key, whose token the API lists with, or the
     * server's OAuth, whose tokens only the vault holds and the Run Worker reads.
     */
    authMethod: text("auth_method").notNull().default("api_key"),
    /**
     * #624 (ADR-0078): whose account agents act as: the workspace's shared one, or each member's own, connected by them
     * on the Connection's OAuth client. A personal Tool is connected by OAuth: the Owner's first connection keeps the
     * client and lists the operations.
     */
    accountMode: text("account_mode").notNull().default("shared"),
    /**
     * #1401 (ADR-0166): `<service>_<alias>`, which names the Tool's actions `<prefix>__<operation>`; chosen at creation
     * and never changed. A trigger of migration 0116 fills it for a Tool an API from before writes during the deploy.
     */
    prefix: text("prefix").notNull(),
  },
  (table) => [
    // The target of the composite foreign key of the operations.
    unique("tool_workspace_id_id_key").on(table.workspaceId, table.id),
    // #1401 (ADR-0166): no two Tools of a workspace share a prefix, a retired one's included: an old name in a transcript,
    // a memory or a resumed run never reaches another account.
    unique("tool_workspace_id_prefix_key").on(table.workspaceId, table.prefix),
    // One Tool per Connection: the Connection is created with it and retired with it.
    unique("tool_connection_id_key").on(table.connectionId),
    foreignKey({
      name: "tool_connection_fk",
      columns: [table.workspaceId, table.connectionId],
      foreignColumns: [connection.workspaceId, connection.id],
    }),
    foreignKey({
      name: "tool_audience_collection_fk",
      columns: [table.workspaceId, table.audienceCollectionId],
      foreignColumns: [collection.workspaceId, collection.id],
    }),
    foreignKey({
      name: "tool_retired_by_fk",
      columns: [table.workspaceId, table.retiredBy],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    index("tool_workspace_id_idx").on(table.workspaceId).where(sql`${table.status} = 'active'`),
    check("tool_status_check", sql`${table.status} in ('active', 'retired')`),
    check("tool_retired_at_check", sql`(${table.status} = 'retired') = (${table.retiredAt} is not null)`),
    check("tool_retired_by_check", sql`(${table.retiredAt} is null) = (${table.retiredBy} is null)`),
    check("tool_auth_method_check", sql`${table.authMethod} in ('api_key', 'oauth')`),
    check("tool_account_mode_check", sql`${table.accountMode} in ('shared', 'personal')`),
    check("tool_personal_oauth_check", sql`${table.accountMode} = 'shared' or ${table.authMethod} = 'oauth'`),
  ],
);

/**
 * #624 (ADR-0078): a member's own account on a personal Tool: the vault's credential, which holds the person in the
 * associated data of its tokens, and when it was connected. Only ids: the account at the server is never kept. One in
 * use per Tool and person; disconnecting, or the Tool retired, marks it removed (ADR-0024).
 */
export const toolAccount = pgTable(
  "tool_account",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    toolId: uuid("tool_id").notNull(),
    userId: uuid("user_id").notNull(),
    /** The credential's id in the vault, bare (ADR-0013). */
    credentialId: uuid("credential_id").notNull(),
    // Set from deps.clock, not by the database default: tests control it.
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    status: text("status").notNull(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    /**
     * #625 (ADR-0078): when the server first refused this person's token during a run (401, 403, or `invalid_grant` at
     * the vault's renewal): only this account needs reconnecting, by its person, and the Tool applies in none of their
     * runs until they connect again, which makes a new row.
     */
    needsReconnectingSince: timestamp("needs_reconnecting_since", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "tool_account_tool_fk",
      columns: [table.workspaceId, table.toolId],
      foreignColumns: [tool.workspaceId, tool.id],
    }),
    foreignKey({
      name: "tool_account_user_fk",
      columns: [table.workspaceId, table.userId],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    uniqueIndex("tool_account_tool_id_user_id_active_key")
      .on(table.toolId, table.userId)
      .where(sql`${table.status} = 'active'`),
    index("tool_account_workspace_id_tool_id_idx").on(table.workspaceId, table.toolId),
    check("tool_account_status_check", sql`${table.status} in ('active', 'removed')`),
    check("tool_account_removed_at_check", sql`(${table.status} = 'removed') = (${table.removedAt} is not null)`),
  ],
);

/**
 * An operation of a Tool (glossary, #382): one tool its server offers, as it described it when the list was last read,
 * and how the Owner classified it. Every operation starts `write`, "Needs approval", because the server's annotations
 * are not to be trusted (P7); only the Owner marks one `read`, or `off` (ADR-0119), which no run is offered. `read_only_hint` keeps what the server said, shown as a
 * suggestion. An operation the server stopped offering is marked removed when the list is read again (ADR-0024).
 */
export const toolOperation = pgTable(
  "tool_operation",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    toolId: uuid("tool_id").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    /** The JSON Schema of the operation's arguments, as the server gave it. */
    inputSchema: jsonb("input_schema").$type<Record<string, unknown>>().notNull(),
    access: text("access").notNull(),
    readOnlyHint: boolean("read_only_hint").notNull(),
    /**
     * #1407: the sha256 of the description and the input schema as the server last gave them, which the daily refresh
     * compares. Null for a row from before it: the refresh then computes it from the values kept.
     */
    fingerprint: text("fingerprint"),
    /**
     * #1407: the operation's revision: new when it is added and at each change of its description or schema. An "Always
     * allow" holds for the revision its approval was asked under, and no other (ADR-0119). Null for a row from before
     * it, or written by a worker that does not know it yet: its id is its revision then.
     */
    revisionId: uuid("revision_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    status: text("status").notNull(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    /**
     * ADR-0168: where `access` came from: the server's annotation, the verb of the name, the judge, or an Owner;
     * `judge_pending`, no rule decided and the judge has not answered yet, while the operation counts as `sensitive`.
     * Null on the operations listed before ADR-0168, which kept the Owner's classification.
     */
    classifiedBy: text("classified_by"),
  },
  (table) => [
    foreignKey({
      name: "tool_operation_tool_fk",
      columns: [table.workspaceId, table.toolId],
      foreignColumns: [tool.workspaceId, tool.id],
    }),
    // An operation is offered once by a Tool at a time; reading the list twice at the same time leaves one.
    uniqueIndex("tool_operation_tool_id_name_active_key")
      .on(table.toolId, table.name)
      .where(sql`${table.status} = 'active'`),
    index("tool_operation_workspace_id_tool_id_idx").on(table.workspaceId, table.toolId),
    // Launch pack (ADR-0119): `off`, an operation the Owner turned off, which no run is offered.
    // ADR-0168: `sensitive`, a write that never runs without a person's approval, at any level.
    check("tool_operation_access_check", sql`${table.access} in ('read', 'write', 'sensitive', 'off')`),
    check(
      "tool_operation_classified_by_check",
      sql`${table.classifiedBy} in ('annotation', 'verb', 'judge', 'judge_pending', 'owner')`,
    ),
    // The judge's sweep finds the few operations it has not classified yet, across workspaces.
    index("tool_operation_judge_pending_idx")
      .on(table.createdAt)
      .where(sql`${table.classifiedBy} = 'judge_pending' and ${table.status} = 'active'`),
    check("tool_operation_status_check", sql`${table.status} in ('active', 'removed')`),
    check("tool_operation_removed_at_check", sql`(${table.status} = 'removed') = (${table.removedAt} is not null)`),
  ],
);

/**
 * #1407 (ADR-0063, amended): what the daily refresh of a Tool's list changed in it: an operation the server started
 * offering, one whose description or schema changed, or one it stopped offering, with how it was before and after.
 * Insert only. No author: the server changed, and the Run Worker read it, not a person (`audit_entry` needs one).
 */
export const toolOperationChange = pgTable(
  "tool_operation_change",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    toolId: uuid("tool_id").notNull(),
    operationName: text("operation_name").notNull(),
    change: text("change").notNull(),
    /** The description, the input schema and the access before the change; null for an operation added. */
    before: jsonb("before").$type<ToolOperationState>(),
    /** The same after the change; null for an operation removed. */
    after: jsonb("after").$type<ToolOperationState>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    foreignKey({
      name: "tool_operation_change_tool_fk",
      columns: [table.workspaceId, table.toolId],
      foreignColumns: [tool.workspaceId, tool.id],
    }),
    // The Tool's page lists its changes, the most recent first.
    index("tool_operation_change_workspace_id_tool_id_created_at_idx").on(
      table.workspaceId,
      table.toolId,
      table.createdAt,
    ),
    check("tool_operation_change_change_check", sql`${table.change} in ('added', 'changed', 'removed')`),
    check(
      "tool_operation_change_states_check",
      sql`(${table.before} is null) = (${table.change} = 'added') and (${table.after} is null) = (${table.change} = 'removed')`,
    ),
  ],
);

/** #1407: an operation as a change of the Tool's list records it. */
export type ToolOperationState = {
  description: string | null;
  inputSchema: Record<string, unknown>;
  access: "read" | "write" | "sensitive" | "off";
};

/**
 * #753 (ADR-0082): a Collection an agent version knows. In the Library, which owns the Collections, as the Tools of a
 * version are (ADR-0064). Insert only, as its version: a trigger in migration 0046 refuses any update or delete, so a
 * run can always tell what the agent knew. A Collection removed later keeps its row (ADR-0024). Each Collection once per
 * version: a unique index in migration 0046, beside the trigger, where the reviewed SQL keeps them.
 */
export const agentVersionCollection = pgTable(
  "agent_version_collection",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    agentVersionId: uuid("agent_version_id").notNull(),
    collectionId: uuid("collection_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    foreignKey({
      name: "agent_version_collection_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agent.workspaceId, agent.id],
    }),
    // The version is one of this agent's own, so it sits in the agent's workspace too.
    foreignKey({
      name: "agent_version_collection_version_fk",
      columns: [table.agentId, table.agentVersionId],
      foreignColumns: [agentVersion.agentId, agentVersion.id],
    }),
    foreignKey({
      name: "agent_version_collection_collection_fk",
      columns: [table.workspaceId, table.collectionId],
      foreignColumns: [collection.workspaceId, collection.id],
    }),
  ],
);

/**
 * #384 (P8): a Tool an agent version may use. Choosing it grants nothing: a run of the version gets the Tool's
 * operations only in a Room where the Tool applies (ADR-0064). In the Library, which owns the Tools, and not in the
 * agents' module, which the Library's tables already depend on through the Rooms'. Insert only, as its version: a
 * trigger in migration 0033 refuses any update or delete, so a run can always tell which Tools it was given. A Tool
 * retired later keeps its row (ADR-0024), and the version keeps pointing at it.
 */
export const agentVersionTool = pgTable(
  "agent_version_tool",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    agentVersionId: uuid("agent_version_id").notNull(),
    toolId: uuid("tool_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    foreignKey({
      name: "agent_version_tool_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agent.workspaceId, agent.id],
    }),
    // The version is one of this agent's own, so it sits in the agent's workspace too.
    foreignKey({
      name: "agent_version_tool_version_fk",
      columns: [table.agentId, table.agentVersionId],
      foreignColumns: [agentVersion.agentId, agentVersion.id],
    }),
    foreignKey({
      name: "agent_version_tool_tool_fk",
      columns: [table.workspaceId, table.toolId],
      foreignColumns: [tool.workspaceId, tool.id],
    }),
    uniqueIndex("agent_version_tool_agent_version_id_tool_id_key").on(table.agentVersionId, table.toolId),
  ],
);

/**
 * #1405: an agent's request, from a run in a Room, for a Tool of the workspace its version was not given, with the
 * reason the agent gave (Room content, read only in the Room). An Owner accepts it, which gives the agent a new version
 * with the Tool, or declines it; the decision is kept, never deleted. One pending request per agent and Tool, in any
 * Room: the unique index is what keeps a repeated request from making another card.
 */
export const toolRequest = pgTable(
  "tool_request",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    roomId: uuid("room_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    toolId: uuid("tool_id").notNull(),
    /** Who asked for the run that asked. */
    requestedBy: uuid("requested_by").notNull(),
    reason: text("reason").notNull(),
    /**
     * The `seq` of its `tool_request.created` in the Room, which holds nothing else: the card finds the request by it.
     * Written in the transaction of the event, right after it.
     */
    roomSeq: integer("room_seq"),
    status: text("status").notNull(),
    // Set from deps.clock, not by the database default: tests control it.
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    decidedBy: uuid("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "tool_request_room_fk",
      columns: [table.workspaceId, table.roomId],
      foreignColumns: [room.workspaceId, room.id],
    }),
    foreignKey({
      name: "tool_request_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agent.workspaceId, agent.id],
    }),
    foreignKey({
      name: "tool_request_tool_fk",
      columns: [table.workspaceId, table.toolId],
      foreignColumns: [tool.workspaceId, tool.id],
    }),
    foreignKey({
      name: "tool_request_requested_by_fk",
      columns: [table.workspaceId, table.requestedBy],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    foreignKey({
      name: "tool_request_decided_by_fk",
      columns: [table.workspaceId, table.decidedBy],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    uniqueIndex("tool_request_pending_key")
      .on(table.workspaceId, table.agentId, table.toolId)
      .where(sql`${table.status} = 'pending'`),
    index("tool_request_workspace_id_room_id_idx").on(table.workspaceId, table.roomId),
    check("tool_request_status_check", sql`${table.status} in ('pending', 'accepted', 'declined')`),
    check("tool_request_decided_at_check", sql`(${table.status} = 'pending') = (${table.decidedAt} is null)`),
    check("tool_request_decided_by_check", sql`(${table.decidedAt} is null) = (${table.decidedBy} is null)`),
  ],
);

/**
 * A Collection a Room uses (#248): the admin of the Room declares it, and only the Room's Collections feed the agent's
 * search in it. Linking and unlinking are written with `collection.added` and `collection.removed`, in the transaction
 * of the event. Unlinking marks the row (ADR-0024), and linking again inserts a new one.
 */
export const roomCollection = pgTable(
  "room_collection",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    roomId: uuid("room_id").notNull(),
    collectionId: uuid("collection_id").notNull(),
    linkedBy: uuid("linked_by").notNull(),
    /**
     * #754 (ADR-0082): the agent that brought the Collection into the Room as it entered; `null` only on the links an
     * admin made before the knowledge moved to the agents. Each agent has its row: the Collection stays while one does.
     */
    agentId: uuid("agent_id"),
    // When it was linked; set from deps.clock.
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    status: text("status").notNull(),
    removedBy: uuid("removed_by"),
    removedAt: timestamp("removed_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "room_collection_room_fk",
      columns: [table.workspaceId, table.roomId],
      foreignColumns: [room.workspaceId, room.id],
    }).onDelete("cascade"),
    // Only a Collection of the Room's own workspace is linked to it.
    foreignKey({
      name: "room_collection_collection_fk",
      columns: [table.workspaceId, table.collectionId],
      foreignColumns: [collection.workspaceId, collection.id],
    }),
    foreignKey({
      name: "room_collection_linked_by_fk",
      columns: [table.workspaceId, table.linkedBy],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    foreignKey({
      name: "room_collection_removed_by_fk",
      columns: [table.workspaceId, table.removedBy],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    // #754: the agent's foreign key and the unique index of a Collection once per agent in the Room are in migration
    // 0047, in the reviewed SQL only, as the insert-only triggers are.
    // The Rooms that use a Collection, counted when it is removed.
    index("room_collection_workspace_id_collection_id_idx")
      .on(table.workspaceId, table.collectionId)
      .where(sql`${table.status} = 'active'`),
    check("room_collection_status_check", sql`${table.status} in ('active', 'removed')`),
    check("room_collection_removed_at_check", sql`(${table.status} = 'removed') = (${table.removedAt} is not null)`),
    check("room_collection_removed_by_check", sql`(${table.removedAt} is null) = (${table.removedBy} is null)`),
  ],
);

/**
 * The `state` of an OAuth flow an Owner started (#247), against CSRF: only its SHA-256 is kept, tied to the person, the
 * workspace and the provider, and to the Connection it reconnects, if it does (#255). It is taken once, within its
 * deadline, by a conditional update; the row stays.
 */
/** #642: the Tool an OAuth flow creates at its return. */
export type PendingTool = {
  connectionId: string;
  name: string;
  serverUrl: string;
  audienceCollectionId: string | null;
  /** #624: absent in a state kept before it, which made a shared Tool. */
  accountMode?: "shared" | "personal";
  /** #1401: the prefix the Owner asked for; absent when they asked for none, or in a state kept before it. */
  prefix?: string;
};

export const oauthState = pgTable(
  "oauth_state",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull(),
    provider: text("provider").notNull(),
    stateHash: text("state_hash").notNull().unique(),
    /** The Connection whose credential the flow replaces (#255); null when it creates a new one. */
    connectionId: uuid("connection_id"),
    /** #642: the Tool an Owner reconnects by the OAuth of its MCP server. */
    toolId: uuid("tool_id"),
    /**
     * #642: the Tool an Owner creates by the OAuth of its MCP server, as asked at the start, created at the return; its
     * Connection's id is chosen at the start, because the vault ties the pending authorization to it.
     */
    pendingTool: jsonb("pending_tool").$type<PendingTool>(),
    /** #624: the flow connects the person's own account on the personal Tool `tool_id`, not the Tool's. */
    ownAccount: boolean("own_account").notNull().default(false),
    // Set from deps.clock, not by the database default: tests control it.
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "oauth_state_user_fk",
      columns: [table.workspaceId, table.userId],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    foreignKey({
      name: "oauth_state_connection_fk",
      columns: [table.workspaceId, table.connectionId],
      foreignColumns: [connection.workspaceId, connection.id],
    }),
    foreignKey({
      name: "oauth_state_tool_fk",
      columns: [table.workspaceId, table.toolId],
      foreignColumns: [tool.workspaceId, tool.id],
    }),
    check("oauth_state_own_account_check", sql`not ${table.ownAccount} or ${table.toolId} is not null`),
    check("oauth_state_provider_check", sql`${table.provider} in ('notion', 'google_drive', 'mcp')`),
    // A Tool's flow creates one Tool or reconnects one; a source's names neither.
    check(
      "oauth_state_tool_check",
      sql`case when ${table.provider} = 'mcp' then (${table.toolId} is null) <> (${table.pendingTool} is null) else ${table.toolId} is null and ${table.pendingTool} is null end`,
    ),
  ],
);

/**
 * A Skill (glossary, #644): a package of instructions and resources an Owner writes once and agents use. `name` is the
 * current version's. Archiving marks the row and keeps it (ADR-0024): the agents that have it keep using it (ADR-0080).
 */
export const skill = pgTable(
  "skill",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    // Written in the same transaction as the version it points to: the foreign key below is checked at commit
    // (DEFERRABLE INITIALLY DEFERRED in migration 0039), because the Skill and its first version point at each other.
    currentVersionId: uuid("current_version_id").notNull(),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    status: text("status").notNull(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  // Typed: the Skill and its versions reference each other, and inferring the type would go around in a circle.
  (table): PgTableExtraConfigValue[] => [
    unique("skill_workspace_id_id_key").on(table.workspaceId, table.id),
    foreignKey({
      name: "skill_created_by_fk",
      columns: [table.workspaceId, table.createdBy],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    foreignKey({
      name: "skill_current_version_fk",
      columns: [table.id, table.currentVersionId],
      foreignColumns: [skillVersion.skillId, skillVersion.id],
    }),
    // The editor picks a Skill by its name; an archived one does not hold it.
    uniqueIndex("skill_workspace_id_name_active_key")
      .on(table.workspaceId, sql`lower(${table.name})`)
      .where(sql`${table.status} = 'active'`),
    check("skill_status_check", sql`${table.status} in ('active', 'archived')`),
    check("skill_archived_at_check", sql`(${table.status} = 'archived') = (${table.archivedAt} is not null)`),
  ],
);

/**
 * One saved configuration of a Skill. Insert only, with its Collections and Tools: a trigger in migration 0039
 * refuses any update or delete, so what a Skill said at a time can always be told.
 */
export const skillVersion = pgTable(
  "skill_version",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    skillId: uuid("skill_id").notNull(),
    number: integer("number").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull(),
    whenToUse: text("when_to_use").notNull(),
    instructions: text("instructions").notNull(),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: "skill_version_skill_fk",
      columns: [table.workspaceId, table.skillId],
      foreignColumns: [skill.workspaceId, skill.id],
    }),
    foreignKey({
      name: "skill_version_created_by_fk",
      columns: [table.workspaceId, table.createdBy],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    // Two edits at the same time cannot both become version n + 1.
    uniqueIndex("skill_version_skill_id_number_key").on(table.skillId, table.number),
    unique("skill_version_skill_id_id_key").on(table.skillId, table.id),
    check("skill_version_number_check", sql`${table.number} > 0`),
  ],
);

/**
 * A Collection a Skill version brought before ADR-0082. No longer written nor read: a Skill has no Collections, the
 * agent does. The rows stay (ADR-0024).
 */
export const skillVersionCollection = pgTable(
  "skill_version_collection",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    skillId: uuid("skill_id").notNull(),
    skillVersionId: uuid("skill_version_id").notNull(),
    collectionId: uuid("collection_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    foreignKey({
      name: "skill_version_collection_skill_fk",
      columns: [table.workspaceId, table.skillId],
      foreignColumns: [skill.workspaceId, skill.id],
    }),
    foreignKey({
      name: "skill_version_collection_version_fk",
      columns: [table.skillId, table.skillVersionId],
      foreignColumns: [skillVersion.skillId, skillVersion.id],
    }),
    foreignKey({
      name: "skill_version_collection_collection_fk",
      columns: [table.workspaceId, table.collectionId],
      foreignColumns: [collection.workspaceId, collection.id],
    }),
    uniqueIndex("skill_version_collection_version_id_collection_id_key").on(table.skillVersionId, table.collectionId),
  ],
);

/** A Tool a Skill version brings. It grants nothing: a run gets it only where the Room allows it (ADR-0064). */
export const skillVersionTool = pgTable(
  "skill_version_tool",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    skillId: uuid("skill_id").notNull(),
    skillVersionId: uuid("skill_version_id").notNull(),
    toolId: uuid("tool_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    foreignKey({
      name: "skill_version_tool_skill_fk",
      columns: [table.workspaceId, table.skillId],
      foreignColumns: [skill.workspaceId, skill.id],
    }),
    foreignKey({
      name: "skill_version_tool_version_fk",
      columns: [table.skillId, table.skillVersionId],
      foreignColumns: [skillVersion.skillId, skillVersion.id],
    }),
    foreignKey({
      name: "skill_version_tool_tool_fk",
      columns: [table.workspaceId, table.toolId],
      foreignColumns: [tool.workspaceId, tool.id],
    }),
    uniqueIndex("skill_version_tool_version_id_tool_id_key").on(table.skillVersionId, table.toolId),
  ],
);

/**
 * #644: a Skill an agent version uses, as `agent_version_tool` (ADR-0064) and for the same reason in the Library. It
 * points at the Skill, not at one of its versions: a run reads the Skill's current version (ADR-0080). Insert only.
 */
export const agentVersionSkill = pgTable(
  "agent_version_skill",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    agentVersionId: uuid("agent_version_id").notNull(),
    skillId: uuid("skill_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    foreignKey({
      name: "agent_version_skill_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agent.workspaceId, agent.id],
    }),
    foreignKey({
      name: "agent_version_skill_version_fk",
      columns: [table.agentId, table.agentVersionId],
      foreignColumns: [agentVersion.agentId, agentVersion.id],
    }),
    foreignKey({
      name: "agent_version_skill_skill_fk",
      columns: [table.workspaceId, table.skillId],
      foreignColumns: [skill.workspaceId, skill.id],
    }),
    uniqueIndex("agent_version_skill_agent_version_id_skill_id_key").on(table.agentVersionId, table.skillId),
    index("agent_version_skill_workspace_id_skill_id_idx").on(table.workspaceId, table.skillId),
  ],
);

/**
 * ADR-0169: a person or a group chosen to talk to an agent in a personal conversation, when its `talk_audience` is
 * `chosen`. Taking one out marks the row (ADR-0024); a removed group, or a person out of the group, stops counting at
 * once, because every read joins the active `workspace_group` and `workspace_group_member`.
 */
export const agentTalker = pgTable(
  "agent_talker",
  // Stryker disable next-line ObjectLiteral: An empty column shape makes Drizzle read undefined.name in its index builder when the schema loads, before any test runs, as for workspace_group (#951).
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    userId: uuid("user_id"),
    groupId: uuid("group_id"),
    chosenBy: uuid("chosen_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    status: text().notNull(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "agent_talker_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agent.workspaceId, agent.id],
    }),
    foreignKey({
      name: "agent_talker_user_fk",
      columns: [table.workspaceId, table.userId],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    foreignKey({
      name: "agent_talker_group_fk",
      columns: [table.workspaceId, table.groupId],
      foreignColumns: [workspaceGroup.workspaceId, workspaceGroup.id],
    }),
    foreignKey({
      name: "agent_talker_chosen_by_fk",
      columns: [table.workspaceId, table.chosenBy],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    uniqueIndex("agent_talker_agent_id_user_id_active_key")
      .on(table.agentId, table.userId)
      .where(sql`${table.status} = 'active' and ${table.userId} is not null`),
    uniqueIndex("agent_talker_agent_id_group_id_active_key")
      .on(table.agentId, table.groupId)
      .where(sql`${table.status} = 'active' and ${table.groupId} is not null`),
    check("agent_talker_subject_check", sql`(${table.userId} is null) <> (${table.groupId} is null)`),
    check("agent_talker_status_check", sql`${table.status} in ('active', 'removed')`),
    check("agent_talker_removed_at_check", sql`(${table.status} = 'removed') = (${table.removedAt} is not null)`),
  ],
);

/**
 * ADR-0168: an agent's access level on a Tool, the same in every Room where the Tool applies: `read_only`, its reads
 * only; `read_write`, reads and plain writes run, a sensitive one asks; `ask`, every write asks. A row also gives the
 * agent the Tool, beside the Tools its version chose: a Tool connected after ADR-0168 gets one per active agent, at
 * `read_write`, granted by the Owner who connected it. A Tool its version chose without a row is at `ask`, the
 * behaviour before ADR-0168. `granted_by` is the Owner who set the level last: a write that runs without approval is
 * decided in their name, while they are still an Owner.
 */
export const agentToolAccess = pgTable(
  "agent_tool_access",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    toolId: uuid("tool_id").notNull(),
    level: text("level").notNull(),
    grantedBy: uuid("granted_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    foreignKey({
      name: "agent_tool_access_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agent.workspaceId, agent.id],
    }),
    foreignKey({
      name: "agent_tool_access_tool_fk",
      columns: [table.workspaceId, table.toolId],
      foreignColumns: [tool.workspaceId, tool.id],
    }),
    foreignKey({
      name: "agent_tool_access_granted_by_fk",
      columns: [table.workspaceId, table.grantedBy],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    uniqueIndex("agent_tool_access_agent_id_tool_id_key").on(table.agentId, table.toolId),
    index("agent_tool_access_workspace_id_tool_id_idx").on(table.workspaceId, table.toolId),
    check("agent_tool_access_level_check", sql`${table.level} in ('read_only', 'read_write', 'ask')`),
  ],
);
