import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  integer,
  type PgTableExtraConfigValue,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { workspace, workspaceMember } from "../identity/index.ts";

/**
 * An agent of the workspace's catalog (#16). `name` is the current one, the one people mention with `@name`; each
 * version keeps the name it had. Archiving marks the row and keeps it (ADR-0024).
 */
export const agent = pgTable(
  "agent",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** ADR-0086: Metis is Agora-owned and never part of the workspace catalog. */
    origin: text().default("workspace"),
    // The version in use. Written in the same transaction as the version it points to: the foreign key below is
    // checked at commit (DEFERRABLE INITIALLY DEFERRED in migration 0006), because the agent and its first version
    // point at each other.
    currentVersionId: uuid("current_version_id").notNull(),
    createdBy: uuid("created_by").notNull(),
    // Set from deps.clock, not by the database default: tests control it.
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    status: text("status").notNull(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    /**
     * #1410 (ADR-0175): the team template's agent this one was written for (`<template>.<key>`), `null` for any other.
     * Applying the template again finds the agent by it, whatever its name now, and never takes a namesake.
     */
    templateAgent: text("template_agent"),
    /**
     * ADR-0169: who talks to it in a personal conversation: `workspace`, anyone of the workspace (the default, also for
     * the agents created before it); `chosen`, the people and groups of `agent_talker`. Not versioned: it is access,
     * not configuration, and a change applies to the conversations already open.
     */
    talkAudience: text("talk_audience").notNull().default("workspace"),
  },
  // Typed: the agent and its versions reference each other, and inferring the type would go around in a circle.
  (table): PgTableExtraConfigValue[] => [
    // The target of agent_version's composite foreign key: a version always sits in its agent's workspace.
    unique("agent_workspace_id_id_key").on(table.workspaceId, table.id),
    // Only a person of the workspace creates an agent in it; a person removed later keeps the row (ADR-0024).
    foreignKey({
      name: "agent_created_by_fk",
      columns: [table.workspaceId, table.createdBy],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    // The current version is one of this agent's own.
    foreignKey({
      name: "agent_current_version_fk",
      columns: [table.id, table.currentVersionId],
      foreignColumns: [agentVersion.agentId, agentVersion.id],
    }),
    // People mention an agent by its name, so it is unique in the workspace without regard to case. An archived
    // agent does not hold it: restoring one whose name was taken in the meantime asks for a new name.
    uniqueIndex("agent_workspace_id_name_active_key")
      .on(table.workspaceId, sql`lower(${table.name})`)
      .where(sql`${table.status} = 'active' and ${table.origin} = 'workspace'`),
    // #1410 (ADR-0175): one active agent per template agent in a workspace, so two clicks at once write one.
    uniqueIndex("agent_workspace_id_template_agent_active_key")
      .on(table.workspaceId, table.templateAgent)
      .where(sql`${table.templateAgent} is not null and ${table.status} = 'active'`),
    uniqueIndex("agent_workspace_id_agora_key").on(table.workspaceId).where(sql`${table.origin} = 'agora'`),
    check("agent_origin_check", sql`${table.origin} in ('workspace', 'agora')`),
    check("agent_talk_audience_check", sql`${table.talkAudience} in ('workspace', 'chosen')`),
    check("agent_status_check", sql`${table.status} in ('active', 'archived')`),
    check("agent_archived_at_check", sql`(${table.status} = 'archived') = (${table.archivedAt} is not null)`),
  ],
);

/**
 * One saved configuration of an agent. Insert only: a trigger in migration 0006 refuses any update or delete, so
 * a run can always tell which instructions and model it used.
 */
export const agentVersion = pgTable(
  "agent_version",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    number: integer("number").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull(),
    instructions: text("instructions").notNull(),
    /** The model's id as the model providers list it (`ModelProvider`). */
    model: text("model").notNull(),
    /**
     * #1292: how the model is reached, by API key (`api`) or by the workspace's subscription (`subscription`). `null`
     * is a version written before #1292, which keeps the rule it had: the subscription when the workspace has one for
     * the model, the API key otherwise.
     */
    modelAccess: text("model_access"),
    /**
     * #1302: how much the model reasons before it answers. Versions written before #1302 have `low`, the default of an
     * agent whose configurer did not choose.
     */
    reasoningLevel: text("reasoning_level").notNull().default("low"),
    /**
     * The person who saved the version. #1309: on a version Agora saved itself (`system_change`), the author of the
     * version it follows, so a reader from before #1309 still finds a member there.
     */
    createdBy: uuid("created_by").notNull(),
    /**
     * #1309: why Agora saved the version itself, with no person behind it: `model_retired` moved the agent off a model
     * no longer offered. `null` for a version a person saved.
     */
    systemChange: text("system_change"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: "agent_version_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agent.workspaceId, agent.id],
    }),
    foreignKey({
      name: "agent_version_created_by_fk",
      columns: [table.workspaceId, table.createdBy],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    // Two edits at the same time cannot both become version n + 1.
    uniqueIndex("agent_version_agent_id_number_key").on(table.agentId, table.number),
    // The target of agent.current_version_id's foreign key.
    unique("agent_version_agent_id_id_key").on(table.agentId, table.id),
    check("agent_version_number_check", sql`${table.number} > 0`),
    check("agent_version_model_access_check", sql`${table.modelAccess} in ('api', 'subscription')`),
    check("agent_version_reasoning_level_check", sql`${table.reasoningLevel} in ('off', 'low', 'medium', 'high')`),
    check("agent_version_system_change_check", sql`${table.systemChange} in ('model_retired')`),
  ],
);

/**
 * #950: which models of the catalog the workspace's agents may use, as Manage → Models sets them. One row per
 * workspace, written the first time an Owner saves; without it every model of the catalog is allowed and the default is
 * computed (#1155: `defaultOf`). Agents keep the model they have when it is switched off: only creating or editing them checks it.
 */
export const modelSetting = pgTable(
  "model_setting",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    /** Providers switched off, by the id the model providers give them (`SupportedModel.provider`). */
    disabledProviders: text("disabled_providers").array().notNull().default(sql`'{}'::text[]`),
    /** Models switched off, by their id; a model of a provider switched off is off too, whatever this says. */
    disabledModels: text("disabled_models").array().notNull().default(sql`'{}'::text[]`),
    /** The model a new agent starts with; one switched off since is no default. */
    defaultModel: text("default_model"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table): PgTableExtraConfigValue[] => [uniqueIndex("model_setting_workspace_id_key").on(table.workspaceId)],
);

/**
 * #1166 (ADR-0133): the workspace's ChatGPT subscription in Manage → Models. `connecting` while a device code waits at
 * the provider (`authorization_id`, the vault's), `connected` once the vault keeps the credential (`credential_id`,
 * with the account), `ended` when the attempt was refused or expired, or the Owner disconnected (ADR-0024: marked, never
 * deleted). At most one row is not ended per workspace and provider. `connection_id` is the Connection the vault seals
 * the credential with. No token is here.
 */
export const modelSubscription = pgTable(
  "model_subscription",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    provider: text().$type<"openai-codex">().notNull(),
    connectionId: uuid("connection_id").notNull(),
    status: text().$type<"connecting" | "connected" | "ended">().notNull(),
    authorizationId: uuid("authorization_id"),
    credentialId: uuid("credential_id"),
    accountId: text("account_id"),
    accountEmail: text("account_email"),
    connectedAt: timestamp("connected_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    /**
     * A credential the vault still holds for this attempt after it ended (disconnected, or ended while the vault
     * finished the sign-in), until the vault retires it; the next disconnection tries again.
     */
    retireCredentialId: uuid("retire_credential_id"),
    /**
     * An attempt ended while still connecting, whose answer from the vault may have been lost: the vault is asked
     * once more about its device code, and a credential it kept for it is retired.
     */
    settleAuthorization: boolean("settle_authorization").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table): PgTableExtraConfigValue[] => [
    uniqueIndex("model_subscription_workspace_id_provider_live_key")
      .on(table.workspaceId, table.provider)
      .where(sql`${table.status} <> 'ended'`),
    check("model_subscription_provider_check", sql`${table.provider} in ('openai-codex')`),
    check("model_subscription_status_check", sql`${table.status} in ('connecting', 'connected', 'ended')`),
    check("model_subscription_ended_at_check", sql`(${table.status} = 'ended') = (${table.endedAt} is not null)`),
    check(
      "model_subscription_connected_check",
      sql`(${table.credentialId} is not null) = (${table.connectedAt} is not null and ${table.accountId} is not null)`,
    ),
  ],
);
