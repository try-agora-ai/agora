import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { agent } from "../agents/index.ts";
import { workspace, workspaceMember } from "../identity/index.ts";
import { room } from "../rooms/index.ts";

/**
 * #1338: what used. `run`, a call to the model of a Run (ADR-0148); the others, a call to the model outside a Run: the
 * Room memory's maintenance, a turn judge, a call's notes, the Output Checker, an assist of an editor.
 */
export type UsageSource =
  | "run"
  | "memory"
  | "turn_judge"
  | "tool_judge"
  | "call_notes"
  | "output_checker"
  | "assist"
  | "call_transcription"
  | "call_voice"
  | "call_session"
  | "meeting";

/**
 * #1321 (ADR-0148): one use that costs, as it happened: each call to the model of a Run and, #1338, each one outside a
 * Run. Only inserted: a trigger
 * refuses any update or delete, as on `audit_entry`; a correction is another row of the credit ledger (ADR-0146), never
 * this one changed. Ids, counts and prices only: never a word of the conversation (ADR-0014).
 *
 * `run_id` has no foreign key: billing reads no table of the runs module, and the module of Runs is the one that writes
 * here (`runs` imports `billing`, never the other way round). The Run is never deleted (ADR-0024).
 */
export const usageEvent = pgTable(
  "usage_event",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    /**
     * What used (`UsageSource`). #1339: a minute of a call: `call_transcription` (a person's speech transcribed),
     * `call_voice` (an agent's reply said by the pipeline), `call_session` (an agent's speech-to-speech session open)
     * and `meeting` (the gateway in an external meeting).
     */
    source: text("source").$type<UsageSource>().notNull(),
    /**
     * #1338: the four are set on a use of a Run (`usage_event_run_shape_check`); outside one, what the use has: the
     * Output Checker its Run, the memory its Room, an assist the person who asked. #1339: a call's minute has its Room,
     * who started the call, and the agent whose voice or session it was.
     */
    runId: uuid("run_id"),
    agentId: uuid("agent_id"),
    roomId: uuid("room_id"),
    requestedBy: uuid("requested_by"),
    model: text("model").notNull(),
    /** The tokens the provider charged at the input price, the cached ones not included. */
    inputTokens: bigint("input_tokens", { mode: "number" }).notNull(),
    cacheReadTokens: bigint("cache_read_tokens", { mode: "number" }).notNull(),
    cacheWriteTokens: bigint("cache_write_tokens", { mode: "number" }).notNull(),
    /** The reasoning tokens included, as the provider charges them. */
    outputTokens: bigint("output_tokens", { mode: "number" }).notNull(),
    reasoningTokens: bigint("reasoning_tokens", { mode: "number" }).notNull(),
    /**
     * Whole millionths of a dollar (ADR-0036), by Agora's price table (ADR-0145). Zero for a use whose usage never
     * arrived: what it is billed is the debit's decision, from the input it sent.
     */
    costMicroUsd: bigint("cost_micro_usd", { mode: "number" }).notNull(),
    /** The version of the price table that priced the call; empty when the usage never arrived. */
    priceVersion: text("price_version"),
    /** The billing multiplier in force when the use happened (ADR-0145): changing it counts only for the uses after. */
    multiplier: numeric("multiplier", { precision: 4, scale: 2, mode: "number" }).notNull(),
    /** How the call reached the model (ADR-0145); empty when the usage never arrived. */
    billingPath: text("billing_path"),
    /**
     * False for a call aborted, or open when its worker died (ADR-0037): `input_tokens` is then what it sent, as an
     * estimate, and the rest zero.
     */
    usageKnown: boolean("usage_known").notNull(),
    /**
     * `run_<id>:attempt:<attempt>:call:<n>`, or #1338 `<source>:<subject>:attempt:<attempt>:call:<n>` outside a Run:
     * the same call written twice, by a retried write or by two readers of a dead
     * worker's heartbeat, is one row. The database guarantees it.
     */
    idempotencyKey: text("idempotency_key").notNull(),
    /** Set from deps.clock, as the rest of the domain. */
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    /** #1321: the position of the call in its attempt, from 1; #1338, set on every call to a model. */
    callIndex: integer("call_index"),
    /**
     * #1339: the call (`call` of the calls module) whose minute this is. No foreign key, as `run_id`: the calls module
     * writes here, and billing reads none of its tables.
     */
    callId: uuid("call_id"),
    /**
     * #1339: the person whose speech was transcribed; empty for an agent's use, the meeting, and the external meeting's
     * track (everyone there at once). No foreign key: a person who left the workspace keeps the minutes they used.
     */
    userId: uuid("user_id"),
    /** #1339: how many milliseconds of the minute were used: audio heard or said, or a session or a meeting open. */
    quantityMs: bigint("quantity_ms", { mode: "number" }),
    /** #1339: the start of the minute (UTC) the use was measured in. */
    windowStart: timestamp("window_start", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("usage_event_workspace_id_idempotency_key_key").on(table.workspaceId, table.idempotencyKey),
    index("usage_event_workspace_id_run_id_idx").on(table.workspaceId, table.runId),
    index("usage_event_workspace_id_occurred_at_idx").on(table.workspaceId, table.occurredAt),
    foreignKey({
      name: "usage_event_room_fk",
      columns: [table.workspaceId, table.roomId],
      foreignColumns: [room.workspaceId, room.id],
    }),
    foreignKey({
      name: "usage_event_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agent.workspaceId, agent.id],
    }),
    foreignKey({
      name: "usage_event_requested_by_fk",
      columns: [table.workspaceId, table.requestedBy],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    check(
      "usage_event_source_check",
      sql`${table.source} in ('run', 'memory', 'turn_judge', 'tool_judge', 'call_notes', 'output_checker', 'assist', 'call_transcription', 'call_voice', 'call_session', 'meeting')`,
    ),
    check(
      "usage_event_run_shape_check",
      sql`${table.source} <> 'run' or (${table.runId} is not null and ${table.agentId} is not null and ${table.roomId} is not null and ${table.requestedBy} is not null and ${table.callIndex} is not null)`,
    ),
    check(
      "usage_event_call_shape_check",
      sql`(${table.source} in ('call_transcription', 'call_voice', 'call_session', 'meeting')) = (${table.callId} is not null and ${table.windowStart} is not null and ${table.quantityMs} is not null and ${table.quantityMs} >= 0)`,
    ),
    index("usage_event_workspace_id_call_id_idx").on(table.workspaceId, table.callId),
    check("usage_event_billing_path_check", sql`${table.billingPath} in ('api', 'subscription')`),
    check(
      "usage_event_counts_check",
      sql`${table.inputTokens} >= 0 and ${table.cacheReadTokens} >= 0 and ${table.cacheWriteTokens} >= 0 and ${table.outputTokens} >= 0 and ${table.reasoningTokens} >= 0 and ${table.costMicroUsd} >= 0 and ${table.callIndex} >= 1`,
    ),
  ],
);

/** ADR-0151: why a use's credits did not move the ledger; the closed list `usage_debit_reason_check` repeats. */
// `no_grant`: the workspace has a plan of its own and no grant at all to take the credits from (a plan set while the
// Run worked).
export const USAGE_DEBIT_REASONS = [
  "enforcement_off",
  "internal_plan",
  "subscription",
  "unknown_usage",
  "no_grant",
] as const;
export type UsageDebitReason = (typeof USAGE_DEBIT_REASONS)[number];

/**
 * #1332 (ADR-0151): what each usage event of a Run cost in credits, once, and its refund, once: `applied` when it moved
 * the credit ledger (ADR-0146) under the same key, or the reason it did not, the shadow debit of `BILLING_ENFORCEMENT=off`
 * included. Only inserted: a trigger refuses update and delete, as on `usage_event`.
 */
export const usageDebit = pgTable(
  "usage_debit",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id),
    /** `debit` when the use was billed, `refund` when its Run failed because of the provider. */
    kind: text("kind").$type<"debit" | "refund">().notNull(),
    /** The usage event's key (ADR-0148), also the key of the ledger's movement when applied. */
    usageKey: text("usage_key").notNull(),
    /** #1338: empty for a use outside a Run (#1339: a call's minute). */
    runId: uuid("run_id"),
    /** The credits the use costs, in millicredits, rounded up once (ADR-0146); zero for a call by the subscription. */
    amountMillicredits: bigint("amount_millicredits", { mode: "number" }).notNull(),
    applied: boolean("applied").notNull(),
    reason: text("reason").$type<UsageDebitReason>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("usage_debit_workspace_id_kind_usage_key_key").on(table.workspaceId, table.kind, table.usageKey),
    index("usage_debit_workspace_id_run_id_idx").on(table.workspaceId, table.runId),
    // #1370 (ADR-0165): the spend-velocity sweep reads each workspace's debits of the last hour.
    index("usage_debit_workspace_id_created_at_idx").on(table.workspaceId, table.createdAt),
    check("usage_debit_kind_check", sql`${table.kind} in ('debit', 'refund')`),
    check("usage_debit_amount_check", sql`${table.amountMillicredits} >= 0`),
    check(
      "usage_debit_reason_check",
      sql`(${table.applied} and ${table.reason} is null) or (not ${table.applied} and ${table.reason} in ('enforcement_off', 'internal_plan', 'subscription', 'unknown_usage', 'no_grant'))`,
    ),
  ],
);
