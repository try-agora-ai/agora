import { RoomEventType } from "@agora/contracts";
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
import { agent } from "../agents/index.ts";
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
    /**
     * #301: the version of the Room's permissions, its set of Collections. Incremented with each `collection.added`
     * and `collection.removed`, in the same transaction, under this row's lock; never by people joining or leaving.
     */
    permissionsVersion: integer("permissions_version").notNull().default(0),
    /**
     * The workspace's default Room (#115): created with the workspace, everyone who joins the workspace joins it.
     * A trigger in migration 0007 refuses to delete it or to take the mark off.
     */
    isDefault: boolean("is_default").notNull().default(false),
    /**
     * #439: when an admin or an Owner archived the Room, `null` while it is active. Archived, it is read-only and
     * leaves its members' list; restoring sets it back to `null`. Nothing of it is deleted (ADR-0029).
     */
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    /**
     * ADR-0086: `room` for a Room; `personal` for a conversation of the personal chat, kept in the same log but not a
     * Room for the product: one member, its owner, who alone reads it. ADR-0135: `direct` for a direct message, two
     * people who alone read it. Every read of Rooms filters `room`.
     */
    kind: text().notNull().default("room"),
    /**
     * ADR-0135: the pair of a direct message, its two people's ids in a fixed order, written at its creation; `null`
     * for any other kind. Unique in the workspace, so the same pair always finds the same one, two openings at once too.
     */
    directKey: text("direct_key"),
    /**
     * ADR-0086 (D3): when the owner deleted the personal conversation, `null` while it is kept. Deleted, no read sees
     * it; a separate purge later removes its events. Only a personal conversation is ever deleted.
     */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    /**
     * #988 (ADR-0110, D6): an admin of the Room turns its memory off: no mark, no proposal, no reading by its agents;
     * its items stay, read-only.
     */
    memoryEnabled: boolean("memory_enabled").notNull().default(true),
    /**
     * #1328 (ADR-0117): how the Room's agents take a turn uncalled. `natural`: they answer what is said to them or to
     * the group, in the chat and in its calls; `called_only`: only when called by name or @mention.
     */
    turnTaking: text("turn_taking").notNull().default("natural"),
    /**
     * #1410 (ADR-0175): the team template this Room was made from (`TEAM_TEMPLATES` id), `null` for any other Room.
     * The template's stable identity in the workspace: applying it again finds this Room, whatever its name.
     */
    teamTemplate: text("team_template"),
    /**
     * #1410 (ADR-0175): the team's lead agent, the first agent that entered the Room; when it leaves, the next agent of
     * the Room takes over, and with none left it is `null` until one enters. Readers check it is still in the Room.
     */
    leadAgentId: uuid("lead_agent_id"),
    /**
     * #1411 (ADR-0171): whether the team's lead agent welcomes each person who enters the Room for the first time.
     * Read only for a team Room; an admin of the Room turns it off.
     */
    welcomeNewMembers: boolean("welcome_new_members").notNull().default(true),
    /**
     * ADR-0169: the catalog agent a personal conversation was opened with, who answers its messages in place of Metis;
     * `null` for a conversation with Metis and for any other kind.
     */
    agentId: uuid("agent_id"),
  },
  (table) => [
    // The target of room_member's composite foreign key: a member row always sits in its Room's workspace.
    unique("room_workspace_id_id_key").on(table.workspaceId, table.id),
    // ADR-0169: the conversation's agent is of its workspace, and only a personal conversation has one.
    foreignKey({
      name: "room_agent_id_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agent.workspaceId, agent.id],
    }),
    check("room_agent_id_check", sql`${table.agentId} is null or ${table.kind} = 'personal'`),
    // One default Room per workspace, also when two transactions try at once.
    uniqueIndex("room_workspace_id_default_key").on(table.workspaceId).where(sql`${table.isDefault}`),
    // #439 (decision 4 of epic #437): the default Room is never archived.
    check("room_default_not_archived_check", sql`not (${table.isDefault} and ${table.archivedAt} is not null)`),
    check("room_kind_check", sql`${table.kind} in ('room', 'personal', 'direct')`),
    check("room_turn_taking_check", sql`${table.turnTaking} in ('natural', 'called_only')`),
    // ADR-0135: one direct message per pair in a workspace; only a direct message has a pair, and it always has one.
    uniqueIndex("room_workspace_id_direct_key_key").on(table.workspaceId, table.directKey),
    check("room_direct_key_check", sql`(${table.kind} = 'direct') = (${table.directKey} is not null)`),
    // ADR-0135: a direct message is never the default Room nor archived.
    check("room_direct_not_default_check", sql`not (${table.kind} = 'direct' and ${table.isDefault})`),
    check("room_direct_not_archived_check", sql`not (${table.kind} = 'direct' and ${table.archivedAt} is not null)`),
    // ADR-0086: a personal conversation is never the default Room nor archived; only it is ever deleted.
    check("room_personal_not_default_check", sql`not (${table.kind} = 'personal' and ${table.isDefault})`),
    check(
      "room_personal_not_archived_check",
      sql`not (${table.kind} = 'personal' and ${table.archivedAt} is not null)`,
    ),
    check("room_deleted_personal_check", sql`${table.deletedAt} is null or ${table.kind} = 'personal'`),
    // #1410 (ADR-0175): one active team Room per template in a workspace; archiving it frees the template.
    uniqueIndex("room_workspace_id_team_template_active_key")
      .on(table.workspaceId, table.teamTemplate)
      .where(sql`${table.teamTemplate} is not null and ${table.archivedAt} is null`),
    // Only a Room of the room kind is a team's, and only a team's Room has a lead.
    check("room_team_kind_check", sql`${table.teamTemplate} is null or ${table.kind} = 'room'`),
    check("room_lead_team_check", sql`${table.leadAgentId} is null or ${table.teamTemplate} is not null`),
    // The lead is an agent of the Room's own workspace.
    foreignKey({
      name: "room_lead_agent_fk",
      columns: [table.workspaceId, table.leadAgentId],
      foreignColumns: [agent.workspaceId, agent.id],
    }),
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
    // ADR-0024: removing or leaving marks the row; it is never deleted. Set exactly when status is `removed`.
    removedAt: timestamp("removed_at", { withTimezone: true }),
    // #304: when the person lost access to a Collection the Room requires. Set exactly when status is `suspended`.
    suspendedAt: timestamp("suspended_at", { withTimezone: true }),
    // #17: the seq of the last event the person saw in the Room. It only grows (`markRoomRead`); a mention after it
    // shows the "@" beside the Room in their list.
    lastReadSeq: bigint("last_read_seq", { mode: "number" }).notNull().default(0),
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
    // One live participation per person, active or suspended (#304); the removed ones stay beside it, so a person
    // can come back (ADR-0024).
    uniqueIndex("room_member_room_id_user_id_active_key")
      .on(table.roomId, table.userId)
      .where(sql`${table.status} in ('active', 'suspended')`),
    // The list of a person's Rooms starts from their memberships.
    index("room_member_workspace_id_user_id_idx").on(table.workspaceId, table.userId),
    check("room_member_role_check", sql`${table.role} in ('admin', 'member')`),
    check("room_member_status_check", sql`${table.status} in ('active', 'suspended', 'removed')`),
    check("room_member_removed_at_check", sql`(${table.status} = 'removed') = (${table.removedAt} is not null)`),
    check("room_member_suspended_at_check", sql`(${table.status} = 'suspended') = (${table.suspendedAt} is not null)`),
  ],
);

/**
 * An agent of the workspace's catalog put in a Room by an admin (#17): only then can the Room mention it. Removing it
 * marks the row (ADR-0024); archiving the agent in the catalog leaves the row as it is.
 */
export const roomAgent = pgTable(
  "room_agent",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    roomId: uuid("room_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    addedBy: uuid("added_by").notNull(),
    // When it was added; the convention's name for it (the issue calls it added_at).
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    status: text("status").notNull(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    /**
     * #757 (ADR-0082): when the agent was suspended in the Room, because a member does not read a Collection it knows.
     * Set exactly when status is `suspended`.
     */
    suspendedAt: timestamp("suspended_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "room_agent_room_fk",
      columns: [table.workspaceId, table.roomId],
      foreignColumns: [room.workspaceId, room.id],
    }).onDelete("cascade"),
    // Only an agent of the Room's own workspace can be in it.
    foreignKey({
      name: "room_agent_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agent.workspaceId, agent.id],
    }),
    foreignKey({
      name: "room_agent_added_by_fk",
      columns: [table.workspaceId, table.addedBy],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    // An agent is in a Room once at a time, active or suspended (#757); a removed row stays beside the new one when it
    // is added again.
    uniqueIndex("room_agent_room_id_agent_id_active_key")
      .on(table.roomId, table.agentId)
      .where(sql`${table.status} in ('active', 'suspended')`),
    // The Rooms an agent is in, for the archive confirmation of the catalog.
    index("room_agent_workspace_id_agent_id_idx").on(table.workspaceId, table.agentId),
    check("room_agent_status_check", sql`${table.status} in ('active', 'suspended', 'removed')`),
    check("room_agent_suspended_at_check", sql`(${table.status} = 'suspended') = (${table.suspendedAt} is not null)`),
    check("room_agent_removed_at_check", sql`(${table.status} = 'removed') = (${table.removedAt} is not null)`),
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
    // #986 (ADR-0110): the text search of a Room's history (`searchRoomMessages`); without it a Room of 50 thousand
    // messages took a p95 of 633 ms, with it 81 ms. The expression must match the query's to be used.
    index("room_event_message_text_idx")
      .using("gin", sql`to_tsvector('simple', ${table.payload} ->> 'text')`)
      .where(sql`${table.type} = 'message.posted'`),
    check("room_event_seq_check", sql`${table.seq} > 0`),
    check("room_event_type_check", sql`${table.type} in ${sql.raw(EVENT_TYPES)}`),
    check("room_event_author_type_check", sql`${table.authorType} in ('user', 'agent', 'system')`),
    check("room_event_author_id_check", sql`(${table.authorType} = 'system') = (${table.authorId} is null)`),
  ],
);

/**
 * The log of audit (glossary): who did what in the workspace, only ever appended to; a trigger in the migration
 * refuses any update or delete. Its types: `owner.room_opened` (#21), an Owner opened a Room they are not a member of;
 * `access.granted` and `access.revoked` (#245), an Owner granted or revoked a person's access to a Collection
 * (ADR-0045); `access.requested` (#303), an admin of a Room asked the Owners for a person's access to a Collection the
 * Room requires, one entry per Collection of the request, or (#756) a person asked for themself the access to the
 * Collections of an agent, with the agent and without a Room; `output_check.passed`, `output_check.flagged` and
 * `output_check.failed` (#302, ADR-0057), the Output Checker's verdict on a run's posted reply, in shadow; `run.stopped`
 * (#387), an active member of a Room stopped a run or removed it from the queue. Ids, codes and numbers only, never the
 * content of a message.
 */
export const auditEntry = pgTable(
  "audit_entry",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    type: text("type").notNull(),
    actorId: uuid("actor_id").notNull(),
    roomId: uuid("room_id"),
    // No foreign key to collection: the library module writes these entries and imports this one, so this one cannot
    // import it back (noImportCycles). The entry is written in the transaction that locked the active Collection.
    collectionId: uuid("collection_id"),
    /** The person the action was about: who received, lost or was asked access for; #685, whose account was withdrawn. */
    subjectId: uuid("subject_id"),
    /**
     * #303: the `eventId` the admin sent with the request; a resend of it finds the entries and emails nobody again.
     * #387: the one sent with a stop, whose resend answers as it did.
     */
    eventId: uuid("event_id"),
    // #302: the run whose reply the Output Checker scored. No foreign key to run, for the reason of collection_id: the
    // runs module imports this one. The entry is written after the run's post, which found the run in the workspace.
    runId: uuid("run_id"),
    // #316: the Connection or the file an Owner removed. No foreign key, for the reason of collection_id; a file is the
    // Connectors' row, in their own database (ADR-0004).
    connectionId: uuid("connection_id"),
    fileId: uuid("file_id"),
    /** How well the chunks support the reply, from 0 to 1, as the Output Checker scored it. */
    score: doublePrecision("score"),
    /** How long the Output Checker took to answer, or to fail. */
    latencyMs: integer("latency_ms"),
    /**
     * Why the Output Checker gave no verdict: `timeout` or `error`. #308: why the gate redid or held the run's reply:
     * `permissions_changed` or `citation_outside_room`.
     */
    reason: text("reason"),
    /** #308: which redo of the run's reply a `gate.redone` is, from 1: one entry per redo, whoever repeats it. */
    redoCount: integer("redo_count"),
    // #382: the Tool an Owner created, gave a new token or retired. No foreign key to tool, for the reason of
    // collection_id: the entry is written in the transaction that locked the Tool.
    toolId: uuid("tool_id"),
    // #756 (ADR-0082): the agent whose Collections a person asked access to, for themself, outside any Room; #968, or
    // an admin asked for a member of the Room, with the Room too, so a resend for another agent is a conflict. No
    // foreign key to agent, for the reason of collection_id: the agents module is not this one's to import. Only an
    // access request names an agent: `audit_entry_agent_id_check`, in the reviewed SQL of migration 0048 only.
    agentId: uuid("agent_id"),
    // #997: the email domain an Owner added, verified or removed in Security, by name: its row is gone after a removal.
    domain: text("domain"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    foreignKey({
      name: "audit_entry_room_fk",
      columns: [table.workspaceId, table.roomId],
      foreignColumns: [room.workspaceId, room.id],
    }),
    // The actor's workspace row is kept when they leave (ADR-0024), so the entry keeps pointing to who acted.
    foreignKey({
      name: "audit_entry_workspace_member_fk",
      columns: [table.workspaceId, table.actorId],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    // The Access log lists the workspace's entries, the most recent first.
    index("audit_entry_workspace_id_created_at_idx").on(table.workspaceId, table.createdAt),
    // The last opening of a Room by an Owner, read before recording another one.
    index("audit_entry_workspace_id_actor_id_room_id_created_at_idx").on(
      table.workspaceId,
      table.actorId,
      table.roomId,
      table.createdAt,
    ),
    // The person who received or lost the access; their workspace row is kept when they leave (ADR-0024).
    foreignKey({
      name: "audit_entry_subject_fk",
      columns: [table.workspaceId, table.subjectId],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    // #303: a request is written once per eventId and Collection; the constraint makes the resend idempotent.
    uniqueIndex("audit_entry_workspace_id_event_id_collection_id_key").on(
      table.workspaceId,
      table.eventId,
      table.collectionId,
    ),
    check(
      "audit_entry_type_check",
      sql`${table.type} in ('owner.room_opened', 'access.granted', 'access.revoked', 'access.requested', 'output_check.passed', 'output_check.flagged', 'output_check.failed', 'gate.released', 'gate.redone', 'gate.held', 'connection.removed', 'file.removed', 'tool.created', 'tool.token_replaced', 'tool.retired', 'tool.account_connected', 'tool.account_disconnected', 'tool.account_withdrawn', 'approval.approved', 'approval.declined', 'approval.auto_approved', 'run.stopped', 'domain.added', 'domain.verified', 'domain.removed')`,
    ),
    // Each type carries what it is about, and only that. #685: a withdrawal of a personal account names whose it was.
    check(
      "audit_entry_subject_check",
      sql`case when ${table.type} in ('access.granted', 'access.revoked')
        then ${table.roomId} is null and ${table.collectionId} is not null and ${table.subjectId} is not null
        when ${table.type} = 'access.requested'
        then (${table.roomId} is not null or ${table.agentId} is not null) and ${table.collectionId} is not null and ${table.subjectId} is not null
        when ${table.type} = 'tool.account_withdrawn'
        then ${table.roomId} is null and ${table.collectionId} is null and ${table.subjectId} is not null
        when ${table.type} in ('connection.removed', 'file.removed') or ${table.type} like 'tool.%' or ${table.type} like 'domain.%'
        then ${table.roomId} is null and ${table.collectionId} is null and ${table.subjectId} is null
        else ${table.roomId} is not null and ${table.collectionId} is null and ${table.subjectId} is null end`,
    ),
    // #387: a stop keeps the `eventId` of its request too, so its resend answers as the request did.
    check(
      "audit_entry_event_id_check",
      sql`(${table.type} in ('access.requested', 'run.stopped')) = (${table.eventId} is not null)`,
    ),
    // #997: an entry of Security names its domain, and only it does.
    check("audit_entry_domain_check", sql`(${table.type} like 'domain.%') = (${table.domain} is not null)`),
    // #387: one stop per eventId; the index above lets two through, its Collection being empty.
    uniqueIndex("audit_entry_workspace_id_event_id_run_stopped_key")
      .on(table.workspaceId, table.eventId)
      .where(sql`${table.type} = 'run.stopped'`),
    // #382: an entry about a Tool names it, and only those do.
    check("audit_entry_tool_id_check", sql`(${table.type} like 'tool.%') = (${table.toolId} is not null)`),
    // #386: a decision of an approval has its run, and nothing of the request's arguments (E12 of epic #4); #387, a stop
    // too.
    // #302: a verdict has its run, its latency and a score from 0 to 1; a failure, its reason and no score. Only the
    // Output Checker's entries carry these columns. Each required column is tested `is not null` on its own: a CHECK
    // passes when its expression is null, and `null >= 0` is null.
    check(
      "audit_entry_output_check_check",
      sql`case when ${table.type} in ('output_check.passed', 'output_check.flagged')
        then ${table.runId} is not null and ${table.latencyMs} is not null and ${table.latencyMs} >= 0
          and ${table.score} is not null and ${table.score} between 0 and 1 and ${table.reason} is null
        when ${table.type} = 'output_check.failed'
        then ${table.runId} is not null and ${table.latencyMs} is not null and ${table.latencyMs} >= 0
          and ${table.score} is null and ${table.reason} is not null and ${table.reason} in ('timeout', 'error')
        when ${table.type} like 'gate.%' then ${table.latencyMs} is null and ${table.score} is null
        when ${table.type} like 'approval.%' or ${table.type} = 'run.stopped'
        then ${table.runId} is not null and ${table.latencyMs} is null and ${table.score} is null and ${table.reason} is null
        else ${table.runId} is null and ${table.latencyMs} is null and ${table.score} is null and ${table.reason} is null end`,
    ),
    // #308: a decision of the gate has its run; a redo, its number and why; a hold, why; a release, neither. Only the
    // gate's entries carry `redo_count`.
    check(
      "audit_entry_gate_check",
      sql`case when ${table.type} = 'gate.released'
        then ${table.runId} is not null and ${table.reason} is null and ${table.redoCount} is null
        when ${table.type} = 'gate.redone'
        then ${table.runId} is not null and ${table.redoCount} is not null and ${table.redoCount} >= 1
          and ${table.reason} is not null and ${table.reason} in ('permissions_changed', 'citation_outside_room')
        when ${table.type} = 'gate.held'
        then ${table.runId} is not null and ${table.redoCount} is null
          and ${table.reason} is not null and ${table.reason} in ('permissions_changed', 'citation_outside_room')
        else ${table.redoCount} is null end`,
    ),
    // #316: the Connection or the file removed, on its own type only.
    check(
      "audit_entry_connection_id_check",
      sql`(${table.type} = 'connection.removed') = (${table.connectionId} is not null)`,
    ),
    check("audit_entry_file_id_check", sql`(${table.type} = 'file.removed') = (${table.fileId} is not null)`),
    // #316: one entry per removal; removing again, or a retry after the commit, writes nothing.
    uniqueIndex("audit_entry_workspace_id_connection_id_removed_key")
      .on(table.workspaceId, table.connectionId)
      .where(sql`${table.type} = 'connection.removed'`),
    uniqueIndex("audit_entry_workspace_id_file_id_removed_key")
      .on(table.workspaceId, table.fileId)
      .where(sql`${table.type} = 'file.removed'`),
    // #302: one verdict per run. The activity that records it may run again (a retry after its commit): the second
    // insert finds this one and writes nothing.
    uniqueIndex("audit_entry_workspace_id_run_id_output_check_key")
      .on(table.workspaceId, table.runId)
      .where(sql`${table.type} like 'output_check.%'`),
    // #308: a run's reply is released or held once, never both; each redo is written once. The steps that write them
    // may run again (a retry after the commit): the second insert finds the first and writes nothing.
    uniqueIndex("audit_entry_workspace_id_run_id_gate_end_key")
      .on(table.workspaceId, table.runId)
      .where(sql`${table.type} in ('gate.released', 'gate.held')`),
    uniqueIndex("audit_entry_workspace_id_run_id_redo_count_gate_redone_key")
      .on(table.workspaceId, table.runId, table.redoCount)
      .where(sql`${table.type} = 'gate.redone'`),
  ],
);

/** ADR-0100: one current reaction per person and message; null preserves a removal without DELETE. */
export const messageReaction = pgTable(
  "message_reaction",
  // Stryker disable next-line ObjectLiteral: An empty column shape makes Drizzle read undefined.name in its index builder during createDb/setup, before tests run; the isolated startup proof is recorded in #905.
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    roomId: uuid("room_id").notNull(),
    messageSeq: bigint("message_seq", { mode: "number" }).notNull(),
    userId: uuid("user_id").notNull(),
    emoji: text(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    foreignKey({
      name: "message_reaction_room_fk",
      columns: [table.workspaceId, table.roomId],
      foreignColumns: [room.workspaceId, room.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "message_reaction_message_fk",
      columns: [table.roomId, table.messageSeq],
      foreignColumns: [roomEvent.roomId, roomEvent.seq],
    }).onDelete("cascade"),
    foreignKey({
      name: "message_reaction_person_fk",
      columns: [table.workspaceId, table.userId],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    uniqueIndex("message_reaction_person_message_key").on(
      table.workspaceId,
      table.roomId,
      table.messageSeq,
      table.userId,
    ),
    check("message_reaction_seq_check", sql`${table.messageSeq} > 0`),
  ],
);
