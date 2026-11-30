import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { agent, agentVersion } from "../agents/index.ts";
import { workspaceMember } from "../identity/index.ts";
import { tool } from "../library/index.ts";
import { room } from "../rooms/index.ts";

/**
 * One piece of work of an agent (#18): a person mentioned it in a message, and it answers that message. Never
 * deleted (ADR-0024). `status` goes queued → working → done, or from working to `limit_reached` or `failed`, which
 * post nothing (#20), or to `cancelled`, which posts what it had written, if anything (#37); each change enters the
 * Room's log as `run.state_changed` in the same transaction. `outcome` says how a finished run ended (#19, #20, #37),
 * without its content. #22: what it spent, summed across every attempt of its model's turn, is kept for the Owner's
 * Runs: never anything of the conversation.
 */
export const run = pgTable(
  "run",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    roomId: uuid("room_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    // The agent's version when the run was asked for: an edit made later does not change what this run uses.
    agentVersionId: uuid("agent_version_id").notNull(),
    // The seq of the message that asked for the run: the context sent to the model ends there.
    triggerSeq: bigint("trigger_seq", { mode: "number" }).notNull(),
    requestedBy: uuid("requested_by").notNull(),
    status: text("status").notNull(),
    // Set from deps.clock, not by the database default: tests control it.
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    // #19: posted, or why the reply did not enter the Room; #20: the limit reached, or why the run failed. Empty
    // while the run is not finished, and for the runs done before #19, which ended without posting.
    outcome: text("outcome"),
    // #20: who dismissed the Room's line of a run that stopped or failed, for everyone in it, and when.
    dismissedAt: timestamp("dismissed_at", { withTimezone: true }),
    dismissedBy: uuid("dismissed_by"),
    // #22: what the run spent (ADR-0036's `RunSpent`), written by the model's turn as each attempt ends. Zero for a
    // run that never called the model, and for the runs finished before #22.
    steps: integer("steps").notNull().default(0),
    activeMs: bigint("active_ms", { mode: "number" }).notNull().default(0),
    // Every input token, the ones read from or written to the provider's cache included, as the telemetry counts them.
    inputTokens: bigint("input_tokens", { mode: "number" }).notNull().default(0),
    outputTokens: bigint("output_tokens", { mode: "number" }).notNull().default(0),
    // Whole millionths of a dollar (ADR-0036): an estimate, the tokens priced by the model's table.
    costMicroUsd: bigint("cost_micro_usd", { mode: "number" }).notNull().default(0),
    // #37: the calls to the model whose usage never arrived (aborted, or open when a worker died), which the cost
    // leaves out: above zero, the cost is incomplete, never a call counted as free (ADR-0037).
    unknownUsageCalls: integer("unknown_usage_calls").notNull().default(0),
    // #233: the run this one repeats, launched by "Try again" on the Room's line of a run that failed or stopped at a
    // limit. Empty for a run a mention asked for.
    retryOf: uuid("retry_of"),
    // #305, G0: the version of the Room's permissions (`room.permissions_version`) the run's current generation began
    // with, written again at each one. Empty for the runs begun before #305, which the gate releases as before.
    permissionsVersion: integer("permissions_version"),
    // #307: the Room's Collections the chunks its posted reply cites came from (G2's labels), written with the post.
    // Empty for a run that posted nothing, posted before #307, or whose sources were generated before it.
    originCollectionIds: uuid("origin_collection_ids").array(),
    // #387: the active member of the Room who stopped the run, or removed it from the queue, written under the Room's
    // lock when they asked, before the run ends: the post and the request for an approval read it under the same lock.
    stoppedBy: uuid("stopped_by"),
    // #1157: why the model could not be reached, before any answer of the provider: a closed code of the runtime's
    // (`AgentRuntimeFailureReason`), never the provider's words (ADR-0014). Empty for every other end, and for the runs
    // failed before #1157.
    modelFailureReason: text("model_failure_reason"),
    // #1313: how the run's calls reached the model, `api` (Agora's key) or `subscription` (the workspace's, ADR-0076),
    // as the runtime reported it. Empty for a run that never called the model, and for the runs before #1313.
    billingPath: text("billing_path"),
  },
  (table) => [
    foreignKey({
      name: "run_room_fk",
      columns: [table.workspaceId, table.roomId],
      foreignColumns: [room.workspaceId, room.id],
    }),
    foreignKey({
      name: "run_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agent.workspaceId, agent.id],
    }),
    // The version is one of this agent's own.
    foreignKey({
      name: "run_agent_version_fk",
      columns: [table.agentId, table.agentVersionId],
      foreignColumns: [agentVersion.agentId, agentVersion.id],
    }),
    foreignKey({
      name: "run_requested_by_fk",
      columns: [table.workspaceId, table.requestedBy],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    foreignKey({
      name: "run_dismissed_by_fk",
      columns: [table.workspaceId, table.dismissedBy],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    foreignKey({
      name: "run_stopped_by_fk",
      columns: [table.workspaceId, table.stoppedBy],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    // #233: a run repeats one of its own workspace's runs; the pair is what the foreign key below points to.
    uniqueIndex("run_workspace_id_id_key").on(table.workspaceId, table.id),
    foreignKey({
      name: "run_retry_of_fk",
      columns: [table.workspaceId, table.retryOf],
      foreignColumns: [table.workspaceId, table.id],
    }),
    // #18: the same message processed twice asks the same agent once. The database guarantees it, not the code.
    // #233: a run launched again by "Try again" answers the same message, so only the runs a mention asked for count.
    uniqueIndex("run_room_id_trigger_seq_agent_id_key")
      .on(table.roomId, table.triggerSeq, table.agentId)
      .where(sql`${table.retryOf} is null`),
    // #233: two clicks of "Try again", or two people at once, launch one run: a run is repeated at most once.
    uniqueIndex("run_retry_of_key").on(table.retryOf),
    // #20: the runs of a Room whose line is still shown, read each time the Room opens; few, so the index stays small.
    // #37: a run cancelled before writing anything has one too.
    index("run_undismissed_room_id_idx")
      .on(table.roomId)
      .where(
        sql`(${table.status} in ('limit_reached', 'failed') or (${table.status} = 'cancelled' and ${table.outcome} = 'nothing_posted')) and ${table.dismissedAt} is null`,
      ),
    // The search for runs stuck in queued or working, which stays small: done is where runs end.
    // #22: the Owner's Runs, newest first, in pages.
    index("run_workspace_id_created_at_idx").on(table.workspaceId, table.createdAt.desc(), table.id.desc()),
    index("run_unfinished_created_at_idx").on(table.createdAt).where(sql`${table.status} in ('queued', 'working')`),
    // #386: `awaiting_approval`, between two stretches of `working`, while a write waits for a person's decision.
    check(
      "run_status_check",
      sql`${table.status} in ('queued', 'working', 'awaiting_approval', 'done', 'limit_reached', 'failed', 'cancelled')`,
    ),
    // #387: a run removed from the queue ended without ever starting. ADR-0151: one out of credits may have ended at its
    // admission, never started, or before a call to the model. #1349: one refused for a held plan never started.
    check(
      "run_started_at_check",
      sql`case when ${table.status} = 'queued' or ${table.outcome} = 'removed_from_queue' then ${table.startedAt} is null when ${table.outcome} in ('credit_limit', 'plan_held', 'agent_cap') then true else ${table.startedAt} is not null end`,
    ),
    check(
      "run_finished_at_check",
      sql`(${table.status} in ('done', 'limit_reached', 'failed', 'cancelled')) = (${table.finishedAt} is not null)`,
    ),
    check(
      "run_outcome_check",
      sql`${table.outcome} is null or (${table.status} = 'done' and ${table.outcome} in ('posted', 'requester_lost_access', 'agent_not_in_room', 'held')) or (${table.status} = 'limit_reached' and ${table.outcome} in ('step_limit', 'active_time_limit', 'cost_limit', 'credit_limit', 'plan_held', 'agent_cap')) or (${table.status} = 'failed' and ${table.outcome} in ('model_unavailable', 'model_refused', 'timeout', 'unexpected_error', 'permissions_changed', 'held_by_gate')) or (${table.status} = 'cancelled' and ${table.outcome} in ('partial_posted', 'nothing_posted', 'stopped', 'removed_from_queue'))`,
    ),
    // #20: a run that stopped or failed always says why; only a done run from before #19 has no outcome. #37: and a
    // cancelled one says what it left in the Room.
    check(
      "run_reason_check",
      sql`${table.status} not in ('limit_reached', 'failed', 'cancelled') or ${table.outcome} is not null`,
    ),
    // #387: a run a person stopped, or removed from the queue, says who.
    check(
      "run_stopped_by_check",
      sql`${table.outcome} is null or ${table.outcome} not in ('stopped', 'removed_from_queue') or ${table.stoppedBy} is not null`,
    ),
    // #1157: only a failed run says why the model could not be reached.
    check(
      "run_model_failure_reason_check",
      sql`${table.modelFailureReason} is null or (${table.status} = 'failed' and ${table.modelFailureReason} in ('credential_read', 'credential_store', 'oauth_refresh', 'oauth_auth', 'api_key_auth', 'not_configured'))`,
    ),
    check("run_dismissed_check", sql`(${table.dismissedAt} is null) = (${table.dismissedBy} is null)`),
    check(
      "run_dismissed_status_check",
      sql`${table.dismissedAt} is null or ${table.status} in ('limit_reached', 'failed') or (${table.status} = 'cancelled' and ${table.outcome} = 'nothing_posted')`,
    ),
    check("run_trigger_seq_check", sql`${table.triggerSeq} > 0`),
    check("run_unknown_usage_calls_check", sql`${table.unknownUsageCalls} >= 0`),
    check("run_billing_path_check", sql`${table.billingPath} in ('api', 'subscription')`),
    check("run_permissions_version_check", sql`${table.permissionsVersion} >= 0`),
    check(
      "run_spent_check",
      sql`${table.steps} >= 0 and ${table.activeMs} >= 0 and ${table.inputTokens} >= 0 and ${table.outputTokens} >= 0 and ${table.costMicroUsd} >= 0`,
    ),
  ],
);

/**
 * Launch pack (ADR-0119): "Always allow" — a person who could approve a write lets the agent make the same operation of
 * the same Tool again without asking, in one Room (`room_id`) or in every Room (`null`). A later request that matches
 * is approved by the rule, still through the gate, and only while its creator could still approve it there; the action
 * runs as any approved one, with the permissions checked again. Revoked, never deleted (ADR-0024).
 */
export const approvalRule = pgTable(
  "approval_rule",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    toolId: uuid("tool_id").notNull(),
    operation: text("operation").notNull(),
    /**
     * #1407: the revision of the operation the rule was given for, the one its approval was asked under; it approves
     * nothing once the operation is in another (its contract changed, or it left and came back). Null: none known.
     */
    operationRevisionId: uuid("operation_revision_id"),
    roomId: uuid("room_id"),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    revokedBy: uuid("revoked_by"),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("approval_rule_workspace_id_id_key").on(table.workspaceId, table.id),
    foreignKey({
      name: "approval_rule_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agent.workspaceId, agent.id],
    }),
    foreignKey({
      name: "approval_rule_tool_fk",
      columns: [table.workspaceId, table.toolId],
      foreignColumns: [tool.workspaceId, tool.id],
    }),
    foreignKey({
      name: "approval_rule_room_fk",
      columns: [table.workspaceId, table.roomId],
      foreignColumns: [room.workspaceId, room.id],
    }),
    foreignKey({
      name: "approval_rule_created_by_fk",
      columns: [table.workspaceId, table.createdBy],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    foreignKey({
      name: "approval_rule_revoked_by_fk",
      columns: [table.workspaceId, table.revokedBy],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    // The rules a request looks up: the active ones of the agent's operation.
    index("approval_rule_active_idx")
      .on(table.workspaceId, table.agentId, table.toolId, table.operation)
      .where(sql`${table.revokedAt} is null`),
    check("approval_rule_revoked_check", sql`(${table.revokedBy} is null) = (${table.revokedAt} is null)`),
  ],
);

/**
 * #386 (E5 of epic #4): a write of a Tool an agent's run asked the Room to approve, its decision and how the action
 * ended. Never deleted (ADR-0024). The arguments are only in the `approval.requested` event; the row keeps their hash,
 * which the execution checks them against. ADR-0069: `status` is one state machine, `pending → approved | declined |
 * expired`, then `approved → executing → executed | failed`, `approved → not_allowed` when the Room no longer allowed
 * it, and `approved | executing → interrupted`; every move is a compare-and-set by `transitionApproval`.
 */
export const approval = pgTable(
  "approval",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    roomId: uuid("room_id").notNull(),
    runId: uuid("run_id").notNull(),
    // The run's wait for an approval this is, from 1: the run's id and it give the approval's id.
    park: integer("park").notNull(),
    toolId: uuid("tool_id").notNull(),
    operation: text("operation").notNull(),
    // SHA-256 of the arguments as the event holds them, in hex.
    argsHash: text("args_hash").notNull(),
    status: text("status").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    decidedBy: uuid("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    /**
     * #626 (ADR-0078): what the run waits for: a decision on a write (`write`), or the own account of who asked for it
     * on a personal Tool (`account`), which their connecting approves; nobody approves it by hand.
     */
    kind: text().$type<"write" | "account">().notNull().default("write"),
    /**
     * Launch pack: why the person declined, when they said; the run's next generation reads it in place of the action's
     * result. Written with `declined` only. Never logged (ADR-0014: it is text a person typed).
     */
    declineReason: text("decline_reason"),
    /** Launch pack: the standing rule that approved it, without a person deciding now; `decided_by` is its creator. */
    ruleId: uuid("rule_id"),
    /**
     * ADR-0168: the agent's "Read and write" level approved it, without a person deciding; `decided_by` is the Owner
     * who set the level. What the Tool's page lists as the writes that ran without approval.
     */
    byLevel: boolean("by_level").notNull().default(false),
    /**
     * #1407: the revision of the operation when the request was written, read under the Room's lock and a share lock on
     * the operation; an "Always allow" given with the decision holds for it alone. Null: the Tool no longer offered it.
     */
    operationRevisionId: uuid("operation_revision_id"),
  },
  (table) => [
    uniqueIndex("approval_run_id_park_key").on(table.runId, table.park),
    check(
      "approval_by_level_check",
      sql`not ${table.byLevel} or (${table.ruleId} is null and ${table.kind} = 'write')`,
    ),
    // ADR-0168: a Tool's writes that ran without approval, the most recent first.
    index("approval_by_level_tool_idx")
      .on(table.workspaceId, table.toolId, table.createdAt)
      .where(sql`${table.byLevel}`),
    check("approval_kind_check", sql`${table.kind} in ('write', 'account')`),
    foreignKey({
      name: "approval_run_fk",
      columns: [table.workspaceId, table.runId],
      foreignColumns: [run.workspaceId, run.id],
    }),
    foreignKey({
      name: "approval_room_fk",
      columns: [table.workspaceId, table.roomId],
      foreignColumns: [room.workspaceId, room.id],
    }),
    foreignKey({
      name: "approval_tool_fk",
      columns: [table.workspaceId, table.toolId],
      foreignColumns: [tool.workspaceId, tool.id],
    }),
    foreignKey({
      name: "approval_decided_by_fk",
      columns: [table.workspaceId, table.decidedBy],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    // The sweep that sends a decision again to a run that may not have heard it, among the few decided ones whose
    // action has not begun.
    index("approval_decided_at_idx").on(table.decidedAt).where(sql`${table.status} in ('approved', 'declined')`),
    // #388: the pending approvals of each of a person's Rooms, counted at every reading of their list of Rooms.
    index("approval_pending_room_idx").on(table.workspaceId, table.roomId).where(sql`${table.status} = 'pending'`),
    check(
      "approval_status_check",
      sql`${table.status} in ('pending', 'approved', 'declined', 'expired', 'cancelled', 'executing', 'executed', 'failed', 'interrupted', 'not_allowed')`,
    ),
    check("approval_park_check", sql`${table.park} > 0`),
    check(
      "approval_decline_reason_check",
      sql`${table.declineReason} is null or (${table.status} = 'declined' and char_length(${table.declineReason}) <= 500)`,
    ),
    check("approval_rule_check", sql`${table.ruleId} is null or ${table.kind} = 'write'`),
    foreignKey({
      name: "approval_rule_fk",
      columns: [table.workspaceId, table.ruleId],
      foreignColumns: [approvalRule.workspaceId, approvalRule.id],
    }),
    // A person decided it, or nobody did: every state after `approved` was approved by someone.
    check(
      "approval_decided_check",
      sql`(${table.status} in ('approved', 'declined', 'executing', 'executed', 'failed', 'interrupted', 'not_allowed')) = (${table.decidedBy} is not null) and (${table.decidedBy} is null) = (${table.decidedAt} is null)`,
    ),
  ],
);

/**
 * #667: one call of a tool by a run, as the steps of its reply list it: the kind of tool (`search` is `search_library`,
 * `operation` an operation of a Tool, `wait` is `wait_for_run`), the Tool and its operation, how it ended and when.
 * Never what the model asked nor what came back (ADR-0014). Only inserted, as the run's log of what it did.
 */
export const runToolCall = pgTable(
  "run_tool_call",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    runId: uuid("run_id").notNull(),
    kind: text("kind").notNull(),
    toolId: uuid("tool_id"),
    operation: text("operation"),
    outcome: text("outcome").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    // The order the calls were recorded in: the clock may give two calls the same instant.
    position: bigint("position", { mode: "number" }).generatedAlwaysAsIdentity().notNull(),
  },
  (table) => [
    foreignKey({
      name: "run_tool_call_run_fk",
      columns: [table.workspaceId, table.runId],
      foreignColumns: [run.workspaceId, run.id],
    }),
    foreignKey({
      name: "run_tool_call_tool_fk",
      columns: [table.workspaceId, table.toolId],
      foreignColumns: [tool.workspaceId, tool.id],
    }),
    index("run_tool_call_workspace_id_run_id_idx").on(table.workspaceId, table.runId),
    check("run_tool_call_kind_check", sql`${table.kind} in ('search', 'operation', 'wait')`),
    // An operation names its Tool and operation; a search or a wait names neither.
    check(
      "run_tool_call_operation_check",
      sql`(${table.kind} = 'operation') = (${table.toolId} is not null) and (${table.toolId} is null) = (${table.operation} is null)`,
    ),
  ],
);

/**
 * ADR-0122: a person's message that called an agent while its run worked in the Room, attached to that run instead of
 * queueing one of its own (a steer). Written with the message, under the Room's lock. The run reads it at its next
 * safe point, between two calls to the model (`read_at`, with `run.messages_read` in the log); a run that ends before
 * reading it queues a run for it in the transaction that ends it (`fallback_run_id`). One or the other, never both:
 * no message is lost and none is answered twice. Never deleted (ADR-0024); ids only, never the message's text.
 */
export const runSteer = pgTable(
  "run_steer",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    roomId: uuid("room_id").notNull(),
    runId: uuid("run_id").notNull(),
    // The seq of the message in the Room's log; its author is who asked, as a mention asks for a run.
    messageSeq: bigint("message_seq", { mode: "number" }).notNull(),
    requestedBy: uuid("requested_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    readAt: timestamp("read_at", { withTimezone: true }),
    fallbackRunId: uuid("fallback_run_id"),
  },
  (table) => [
    foreignKey({
      name: "run_steer_run_fk",
      columns: [table.workspaceId, table.runId],
      foreignColumns: [run.workspaceId, run.id],
    }),
    foreignKey({
      name: "run_steer_room_fk",
      columns: [table.workspaceId, table.roomId],
      foreignColumns: [room.workspaceId, room.id],
    }),
    foreignKey({
      name: "run_steer_requested_by_fk",
      columns: [table.workspaceId, table.requestedBy],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    foreignKey({
      name: "run_steer_fallback_run_fk",
      columns: [table.workspaceId, table.fallbackRunId],
      foreignColumns: [run.workspaceId, run.id],
    }),
    // A message steers a run at most once; a resent message finds the steer it wrote.
    uniqueIndex("run_steer_run_id_message_seq_key").on(table.runId, table.messageSeq),
    index("run_steer_room_id_message_seq_idx").on(table.roomId, table.messageSeq),
    // The steers a run has yet to read, polled at each of its steps.
    index("run_steer_unread_run_id_idx")
      .on(table.runId)
      .where(sql`${table.readAt} is null and ${table.fallbackRunId} is null`),
    check("run_steer_message_seq_check", sql`${table.messageSeq} > 0`),
    check("run_steer_read_or_fallback_check", sql`${table.readAt} is null or ${table.fallbackRunId} is null`),
  ],
);

/**
 * #1411 (ADR-0171): the welcome of a person into a team Room by its lead agent, at most once per Room and person: the
 * mark is written with the welcome's run, in its transaction under the Room's lock, so the Room's creation and an entry,
 * or the same entry twice, ask for one run. A welcome refused (switched off, no credits) writes none. `first_task` is a
 * first task of the team's template for the lead, catalog text the run suggests; never anything of the Room.
 */
export const runWelcome = pgTable(
  "run_welcome",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    roomId: uuid("room_id").notNull(),
    userId: uuid("user_id").notNull(),
    runId: uuid("run_id").notNull(),
    firstTask: text("first_task"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    foreignKey({
      name: "run_welcome_room_fk",
      columns: [table.workspaceId, table.roomId],
      foreignColumns: [room.workspaceId, room.id],
    }),
    foreignKey({
      name: "run_welcome_user_fk",
      columns: [table.workspaceId, table.userId],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    foreignKey({
      name: "run_welcome_run_fk",
      columns: [table.workspaceId, table.runId],
      foreignColumns: [run.workspaceId, run.id],
    }),
    // Once per Room and person: the database guarantees it, not the code.
    uniqueIndex("run_welcome_room_id_user_id_key").on(table.workspaceId, table.roomId, table.userId),
    uniqueIndex("run_welcome_run_id_key").on(table.runId),
  ],
);
