import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  customType,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { AgentCreation, CreationRule, WorkspaceFeature } from "../policy/index.ts";

// ADR-0020: Better Auth reads and writes these tables through its Drizzle adapter. Their columns follow the
// models it expects (`user`, `session`, `account`, `verification` and the organization plugin, renamed to
// `workspace` and `workspace_member`); the property names are the field names it uses.

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();

/** A person who signed in. Global by design (ADR-0020): one person, one row, whatever the workspace. */
export const user = pgTable("user", {
  id: uuid("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// Columns named by their keys (#948): an explicit name equal to the key is a mutant nothing can tell apart.
export const workspace = pgTable(
  "workspace",
  {
    id: uuid().primaryKey(),
    name: text().notNull(),
    slug: text().notNull().unique(),
    // The plugin's model has them; the product shows no logo and keeps no metadata yet.
    logo: text(),
    metadata: jsonb(),
    /**
     * Governance → "Who can create agents" (#948). A new workspace starts with `everyone`; the migration gave the
     * workspaces that existed before it `owners`, so they kept creating agents as they did. The check below allows only
     * the two values of the type.
     */
    agentCreation: text("agent_creation").$type<AgentCreation>().notNull().default("everyone"),
    /**
     * Governance → "Who can create Skills" (#996). A new workspace starts with `everyone`, as agents do; the migration
     * gave the workspaces that existed before it `owners`, so only their Owners kept creating Skills (#644).
     */
    roomMemoryEnabled: boolean("room_memory_enabled").notNull().default(true),
    skillCreation: text("skill_creation").$type<CreationRule>().notNull().default("everyone"),
    createdAt: createdAt(),
  },
  (table) => [
    // #996: `groups` lets the Owners and the people of the chosen groups (`governance_group`) create them.
    check("workspace_agent_creation_check", sql`${table.agentCreation} in ('everyone', 'owners', 'groups')`),
    check("workspace_skill_creation_check", sql`${table.skillCreation} in ('everyone', 'owners', 'groups')`),
  ],
);

export const workspaceMember = pgTable(
  "workspace_member",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    /** An Owner allowed this member to create agents. An Owner always can, whatever this says (#10). */
    canManageAgents: boolean("can_manage_agents").notNull().default(false),
    createdAt: createdAt(),
    // Soft delete (ADR-0024): removing a person from the workspace keeps the row, marked `removed`
    // with the date, and every read takes only `active` rows. The login library inserts without a status.
    status: text("status").notNull().default("active"),
    removedAt: timestamp("removed_at", { withTimezone: true }),
  },
  (table) => [
    // Also the target of room_member's foreign key, so it covers removed rows: a person who comes back to the
    // workspace gets their row back instead of a second one.
    uniqueIndex("workspace_member_workspace_id_user_id_key").on(table.workspaceId, table.userId),
    // A person belongs to one workspace until belonging to several is built (out of scope in #9); a workspace
    // they were removed from does not count.
    uniqueIndex("workspace_member_user_id_key").on(table.userId).where(sql`${table.status} = 'active'`),
    // The plugin's `admin` role is not used: the workspace has Owners, Managers and members (ADR-0107).
    check("workspace_member_role_check", sql`${table.role} in ('owner', 'manager', 'member')`),
    check("workspace_member_status_check", sql`${table.status} in ('active', 'removed')`),
    check("workspace_member_removed_at_check", sql`(${table.status} = 'removed') = (${table.removedAt} is not null)`),
  ],
);

/**
 * An invitation of an email to the workspace: the plugin's `invitation` model, renamed. The rules are ours
 * (ADR-0026): the link carries a random token stored only as its SHA-256, and `expired` is derived from
 * `expires_at` instead of stored.
 */
export const invite = pgTable(
  "invite",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    /** Lowercase, so that the same address in other letters is the same invite. */
    email: text("email").notNull(),
    role: text("role").notNull(),
    status: text("status").notNull(),
    inviterId: uuid("inviter_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    // One open invite per address: inviting it again renews this one instead of creating another, also when two
    // Owners invite at the same time.
    uniqueIndex("invite_workspace_id_email_pending_key")
      .on(table.workspaceId, table.email)
      .where(sql`${table.status} = 'pending'`),
    // An invite makes a member; Owners and Managers are named by an Owner afterwards (ADR-0107).
    check("invite_role_check", sql`${table.role} in ('member')`),
    check("invite_status_check", sql`${table.status} in ('pending', 'accepted', 'revoked')`),
    check("invite_email_check", sql`${table.email} = lower(${table.email})`),
  ],
);

/**
 * #1074 (ADR-0127): the Ágora operator's permission for an email to create a workspace while sign-up is by
 * invitation. Global, as `user`: it belongs to no workspace until it creates one. `expired` is derived from
 * `expires_at`, as an invite's.
 */
export const signupInvite = pgTable(
  "signup_invite",
  {
    id: uuid().primaryKey(),
    /** Lowercase, so that the same address in other letters is the same invite. */
    email: text().notNull(),
    status: text().$type<"pending" | "used" | "revoked">().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /** Who created a workspace with it; set with `used`. */
    usedBy: uuid("used_by").references(() => user.id, { onDelete: "set null" }),
    usedAt: timestamp("used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    // One open invite per address: inviting it again renews this one.
    uniqueIndex("signup_invite_email_pending_key").on(table.email).where(sql`${table.status} = 'pending'`),
    index("signup_invite_email_idx").on(table.email, table.createdAt),
    check("signup_invite_status_check", sql`${table.status} in ('pending', 'used', 'revoked')`),
    check("signup_invite_email_check", sql`${table.email} = lower(${table.email})`),
    check("signup_invite_used_at_check", sql`(${table.status} = 'used') = (${table.usedAt} is not null)`),
    check("signup_invite_revoked_at_check", sql`(${table.status} = 'revoked') = (${table.revokedAt} is not null)`),
  ],
);

/** #1074: a signed-in person without a workspace or a sign-up invite who asked for one. Global, as `user`. */
export const waitlistEntry = pgTable("waitlist_entry", {
  id: uuid().primaryKey(),
  /** Once per person: asking again keeps the first request. */
  userId: uuid("user_id")
    .notNull()
    .unique()
    .references(() => user.id, { onDelete: "cascade" }),
  createdAt: createdAt(),
});

/**
 * #1413 (ADR-0173): the address that took a Trial by creating a workspace on the web, once. Global, as `signup_invite`:
 * it outlives the workspace and the person, so a second workspace from the same address gets no second Trial. The
 * unique email is what holds that under concurrency.
 */
export const trialClaim = pgTable(
  "trial_claim",
  {
    id: uuid().primaryKey(),
    /** Lowercase, so that the same address in other letters is the same claim. */
    email: text().notNull().unique(),
    /** Who took it; kept as `null` when the person is deleted, so the address still counts. */
    userId: uuid("user_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (table) => [check("trial_claim_email_check", sql`${table.email} = lower(${table.email})`)],
);

/** The bytes of a file kept in the row; drizzle-orm 0.45 has no column of its own for it. */
const bytea = customType<{ data: Uint8Array; driverData: Buffer }>({
  dataType: () => "bytea",
  fromDriver: (value) => new Uint8Array(value.buffer, value.byteOffset, value.byteLength),
  toDriver: (value) => Buffer.from(value.buffer, value.byteOffset, value.byteLength),
});

/**
 * ADR-0137 (#1203): the copy of the photo a person's Google or Microsoft profile had when they last signed in. Global,
 * as `user`: one per person, whatever the workspace; who may read it is decided by the workspace the reader shares
 * with the person. Signing in again replaces the active one, and `updated_at` is the version the web puts in its
 * address. When the provider has no photo any more, the row is marked `removed` with the date (ADR-0024), never deleted;
 * a photo that comes back is a new row.
 */
export const userPhoto = pgTable(
  "user_photo",
  {
    id: uuid().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** Read from the bytes, never from the provider's header: only these are served, so no SVG carries a script. */
    mediaType: text("media_type").$type<PhotoMediaType>().notNull(),
    content: bytea("content").notNull(),
    status: text().$type<"active" | "removed">().notNull().default("active"),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    // One photo shown per person; a removed one stays, and the next is a new row (ADR-0024).
    uniqueIndex("user_photo_user_id_active_key").on(table.userId).where(sql`${table.status} = 'active'`),
    check("user_photo_status_check", sql`${table.status} in ('active', 'removed')`),
    check("user_photo_removed_at_check", sql`(${table.status} = 'removed') = (${table.removedAt} is not null)`),
    check(
      "user_photo_media_type_check",
      sql`${table.mediaType} in ('image/jpeg', 'image/png', 'image/webp', 'image/gif')`,
    ),
    // ADR-0137: the size the fetch accepts, kept by the database too.
    check("user_photo_content_size_check", sql`octet_length(${table.content}) between 1 and 524288`),
  ],
);

export type PhotoMediaType = "image/jpeg" | "image/png" | "image/webp" | "image/gif";

/**
 * ADR-0132: a feature of the closed list that the operator turned on for the workspace, without a deploy. A row
 * `enabled` is the switch on, since `created_at`; turning it off marks the row `disabled` with the date (ADR-0024: data
 * is marked, never deleted), and turning it on again adds another, so the rows are the feature's history. Who turned it on is not
 * kept: the operator is not a person of the product, and the command's log line records the change.
 */
export const workspaceFeature = pgTable(
  "workspace_feature",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    feature: text().$type<WorkspaceFeature>().notNull(),
    createdAt: createdAt(),
    status: text().$type<"enabled" | "disabled">().notNull().default("enabled"),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
  },
  (table) => [
    // Turning a feature on twice keeps one row on, also when two operators do it at once.
    uniqueIndex("workspace_feature_workspace_id_feature_enabled_key")
      .on(table.workspaceId, table.feature)
      .where(sql`${table.status} = 'enabled'`),
    check("workspace_feature_status_check", sql`${table.status} in ('enabled', 'disabled')`),
    check(
      "workspace_feature_disabled_at_check",
      sql`(${table.status} = 'disabled') = (${table.disabledAt} is not null)`,
    ),
    // The closed list of the `policy` module (ADR-0132): a new feature is added here and to `WORKSPACE_FEATURES`
    // together; `workspace-feature.unit.test.ts` compares them.
    check("workspace_feature_feature_check", sql`${table.feature} in ('subscription_models', 'operation_search')`),
  ],
);

/** A signed-in browser. Global by design (ADR-0020); the workspace it acts in is `active_workspace_id`. */
export const session = pgTable(
  "session",
  {
    id: uuid("id").primaryKey(),
    token: text("token").notNull().unique(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    activeWorkspaceId: uuid("active_workspace_id").references(() => workspace.id, { onDelete: "set null" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("session_user_id_idx").on(table.userId)],
);

/** The link between a person and a Google or Microsoft account. Global by design (ADR-0020). */
export const account = pgTable(
  "account",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    providerId: text("provider_id").notNull(),
    /** The person's id at the provider. */
    accountId: text("account_id").notNull(),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    password: text("password"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    // Signing in again with the same provider account finds this row instead of creating another person.
    uniqueIndex("account_provider_id_account_id_key").on(table.providerId, table.accountId),
    index("account_user_id_idx").on(table.userId),
  ],
);

/** Short-lived values of the login flows. Global by design (ADR-0020). */
export const verification = pgTable(
  "verification",
  {
    id: uuid("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("verification_identifier_idx").on(table.identifier)],
);
