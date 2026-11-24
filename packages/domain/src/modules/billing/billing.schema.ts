import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { agent } from "../agents/index.ts";
import { workspace, workspaceMember } from "../identity/index.ts";
import type { PlanId, PlanStatus } from "./plan-catalog.ts";

// ADR-0146: the credit ledger. Amounts are whole millicredits (1 credit = 1,000), never floating point.

/** What a credit grant came from (ADR-0146); the closed list the `credit_grant_kind_check` repeats. */
export const CREDIT_GRANT_KINDS = ["plan_monthly", "promotional", "top_up", "operator_adjustment"] as const;
export type CreditGrantKind = (typeof CREDIT_GRANT_KINDS)[number];

/** What a ledger entry records (ADR-0146); the closed list the `credit_entry_kind_check` repeats. */
export const CREDIT_ENTRY_KINDS = ["grant", "reserve", "release", "debit", "refund", "expire", "adjust"] as const;
export type CreditEntryKind = (typeof CREDIT_ENTRY_KINDS)[number];

const millicredits = (name: string) => bigint(name, { mode: "number" });

/**
 * ADR-0146: each time credits entered the workspace, with its expiry (`null`: never) and its priority among grants
 * that expire together (lower first). Only inserted: a migration trigger refuses update and delete. What is left of a
 * grant is the sum of its `credit_entry` rows.
 */
export const creditGrant = pgTable(
  "credit_grant",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id),
    kind: text("kind").$type<CreditGrantKind>().notNull(),
    amountMillicredits: millicredits("amount_millicredits").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    priority: integer("priority").notNull(),
    /** Where the money came from: the payment provider's id of the invoice or payment, or `operator`. */
    source: text("source").notNull(),
    /** Who granted: `system`, `operator:<handle>` (never an email) or `user_…`. */
    grantedBy: text("granted_by").notNull(),
    /** Granting twice with the same key grants once. */
    idempotencyKey: text("idempotency_key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    unique("credit_grant_workspace_id_id_key").on(table.workspaceId, table.id),
    uniqueIndex("credit_grant_workspace_id_idempotency_key_key").on(table.workspaceId, table.idempotencyKey),
    index("credit_grant_workspace_id_expires_at_idx").on(table.workspaceId, table.expiresAt),
    check("credit_grant_amount_check", sql`${table.amountMillicredits} > 0`),
    check(
      "credit_grant_kind_check",
      sql`${table.kind} in ('plan_monthly', 'promotional', 'top_up', 'operator_adjustment')`,
    ),
  ],
);

/**
 * ADR-0146: the ledger. Each movement writes one row per grant it touched, with a signed amount; a grant's rows add up
 * to what is left of it. Only inserted: a correction is another row, as in the Room's log.
 */
export const creditEntry = pgTable(
  "credit_entry",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id),
    grantId: uuid("grant_id").notNull(),
    kind: text("kind").$type<CreditEntryKind>().notNull(),
    amountMillicredits: millicredits("amount_millicredits").notNull(),
    /** The movement the row belongs to: a debit's key, a reservation's key, the grant's key. */
    idempotencyKey: text("idempotency_key").notNull(),
    /** Who moved the credits: `system`, `operator:<handle>` or `user_…`. */
    actor: text("actor").notNull(),
    reason: text("reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    foreignKey({
      name: "credit_entry_grant_fk",
      columns: [table.workspaceId, table.grantId],
      foreignColumns: [creditGrant.workspaceId, creditGrant.id],
    }),
    // The same movement never touches a grant twice: the debit sent again is the one already written.
    uniqueIndex("credit_entry_workspace_id_kind_idempotency_key_grant_id_key").on(
      table.workspaceId,
      table.kind,
      table.idempotencyKey,
      table.grantId,
    ),
    index("credit_entry_workspace_id_grant_id_idx").on(table.workspaceId, table.grantId),
    check("credit_entry_amount_check", sql`${table.amountMillicredits} <> 0`),
    check(
      "credit_entry_kind_check",
      sql`${table.kind} in ('grant', 'reserve', 'release', 'debit', 'refund', 'expire', 'adjust')`,
    ),
    check(
      "credit_entry_sign_check",
      sql`(${table.kind} in ('grant', 'release', 'refund') and ${table.amountMillicredits} > 0) or (${table.kind} in ('reserve', 'debit', 'expire') and ${table.amountMillicredits} < 0) or ${table.kind} = 'adjust'`,
    ),
  ],
);

/**
 * ADR-0146: the workspace's balance, a projection of `credit_entry` written in the same transaction. Its row is the
 * lock every movement takes (`FOR UPDATE`), after the Room's when both are held.
 */
export const creditBalance = pgTable(
  "credit_balance",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id),
    /** What can be spent now: every entry's sum. */
    availableMillicredits: millicredits("available_millicredits").notNull(),
    /** What open reservations hold, already out of `available`. */
    reservedMillicredits: millicredits("reserved_millicredits").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("credit_balance_workspace_id_key").on(table.workspaceId),
    // ADR-0151: the last call of a Run may take the balance below zero by what it cost, never more than one movement.
    check("credit_balance_available_check", sql`${table.availableMillicredits} >= -1000000000000`),
    check("credit_balance_reserved_check", sql`${table.reservedMillicredits} >= 0`),
  ],
);

/**
 * ADR-0149: the workspace's plan as it stands now, one row per workspace, changed only by `setWorkspacePlan` under its
 * lock. A workspace without a row is on the `internal` plan: as before plans existed. Every change is also written to
 * `workspace_plan_change`, which is never changed.
 */
export const workspacePlan = pgTable(
  "workspace_plan",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id),
    plan: text("plan").$type<PlanId>().notNull(),
    status: text("status").$type<PlanStatus>().notNull(),
    cycleStartedAt: timestamp("cycle_started_at", { withTimezone: true }).notNull(),
    cycleEndsAt: timestamp("cycle_ends_at", { withTimezone: true }).notNull(),
    /**
     * ADR-0152: when the first failed payment made the plan past due, the start of its grace; `null` unless the plan
     * is `past_due` or `held`.
     */
    pastDueSince: timestamp("past_due_since", { withTimezone: true }),
    /**
     * ADR-0152: when a paid plan change moved the plan within the cycle; `null` while the plan is the one the cycle
     * started on. An older change, told late, does not move the plan back.
     */
    planChangedAt: timestamp("plan_changed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("workspace_plan_workspace_id_key").on(table.workspaceId),
    check(
      "workspace_plan_plan_check",
      sql`${table.plan} in ('trial', 'starter', 'growth', 'scale', 'enterprise', 'internal')`,
    ),
    check("workspace_plan_status_check", sql`${table.status} in ('trial', 'active', 'past_due', 'held', 'canceled')`),
    check("workspace_plan_cycle_check", sql`${table.cycleEndsAt} > ${table.cycleStartedAt}`),
    check(
      "workspace_plan_past_due_since_check",
      sql`(${table.pastDueSince} is null) = (${table.status} not in ('past_due', 'held'))`,
    ),
  ],
);

/**
 * ADR-0149: the history of a workspace's plan, one row per change, with who made it. Only inserted: a migration
 * trigger refuses update and delete, as in the credit ledger.
 */
export const workspacePlanChange = pgTable(
  "workspace_plan_change",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id),
    /** The plan before the change; `null` when the workspace had none (the `internal` plan by default). */
    previousPlan: text("previous_plan").$type<PlanId>(),
    plan: text("plan").$type<PlanId>().notNull(),
    status: text("status").$type<PlanStatus>().notNull(),
    cycleStartedAt: timestamp("cycle_started_at", { withTimezone: true }).notNull(),
    cycleEndsAt: timestamp("cycle_ends_at", { withTimezone: true }).notNull(),
    /** Who changed it: `operator:<handle>` (never an email), `system` or, later, the payment provider. */
    changedBy: text("changed_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("workspace_plan_change_workspace_id_created_at_idx").on(table.workspaceId, table.createdAt),
    check(
      "workspace_plan_change_plan_check",
      sql`${table.plan} in ('trial', 'starter', 'growth', 'scale', 'enterprise', 'internal')`,
    ),
    check(
      "workspace_plan_change_status_check",
      sql`${table.status} in ('trial', 'active', 'past_due', 'held', 'canceled')`,
    ),
  ],
);

/**
 * ADR-0150: the payment provider's customer of each workspace, created the first time its Owner opens a checkout. One
 * per workspace and one workspace per customer: a paid invoice reaches the workspace through this row only.
 */
export const billingCustomer = pgTable(
  "billing_customer",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id),
    /** The provider that keeps the customer; `stripe` only, for now. */
    provider: text("provider").notNull(),
    /** The provider's id of the customer (`cus_…`). */
    customerId: text("customer_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("billing_customer_workspace_id_key").on(table.workspaceId),
    uniqueIndex("billing_customer_provider_customer_id_key").on(table.provider, table.customerId),
    check("billing_customer_provider_check", sql`${table.provider} in ('stripe')`),
  ],
);

/**
 * ADR-0161: where an automatic top-up's charge stands; the closed list the `auto_top_up_charge_status_check` repeats.
 * `pending` and `abandoned` are open: at most one per workspace, and while one is open no other charge is made.
 * `abandoned` is a charge whose fate the provider never told: it stays open until its paid invoice, or the operator
 * asking the provider, settles it. `paid` is settled with its credits granted; `failed` is settled as charging nothing.
 */
export type AutoTopUpChargeStatus = "pending" | "paid" | "failed" | "abandoned";

/**
 * ADR-0161: the workspace's automatic top-up, set by its Owner: when the available balance falls below
 * `threshold_credits`, a pack of `pack_credits` is charged to the saved card, up to `monthly_limit_credits` charged in
 * a calendar month (UTC). A failed charge pauses it (`paused_reason`) until the Owner saves it again. Turned off, it is
 * marked (`turned_off_at`), never deleted (ADR-0024); saving it again turns it on.
 */
export const autoTopUp = pgTable(
  "auto_top_up",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id),
    thresholdCredits: integer("threshold_credits").notNull(),
    packCredits: integer("pack_credits").notNull(),
    monthlyLimitCredits: integer("monthly_limit_credits").notNull(),
    /** `null` while it charges; `payment_failed` or `no_payment_method` once a charge could not be made. */
    pausedReason: text("paused_reason").$type<"payment_failed" | "no_payment_method">(),
    /** When the Owner turned it off; `null` while it is on. */
    turnedOffAt: timestamp("turned_off_at", { withTimezone: true }),
    /** Who saved it last: `user_…`. */
    updatedBy: text("updated_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("auto_top_up_workspace_id_key").on(table.workspaceId),
    check("auto_top_up_threshold_check", sql`${table.thresholdCredits} > 0`),
    check("auto_top_up_limit_check", sql`${table.monthlyLimitCredits} >= ${table.packCredits}`),
    check(
      "auto_top_up_paused_reason_check",
      sql`${table.pausedReason} is null or ${table.pausedReason} in ('payment_failed', 'no_payment_method')`,
    ),
  ],
);

/**
 * ADR-0161: each charge an automatic top-up made. Written under the lock of the workspace's `auto_top_up` row before
 * the provider is asked, and at most one open (`pending` or `abandoned`) per workspace, by a partial unique index: no
 * second charge exists while one is unsettled. A paid charge counts toward the monthly limit of the month it was
 * settled in (`settled_at`). The provider's calls carry a key derived from `period` and `sequence`, so a charge asked
 * again is the same charge.
 */
export const autoTopUpCharge = pgTable(
  "auto_top_up_charge",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id),
    /** The calendar month (UTC) the charge was made in, as `YYYY-MM`: with `sequence`, its reference at the provider. */
    period: text("period").notNull(),
    sequence: integer("sequence").notNull(),
    credits: integer("credits").notNull(),
    amountUsdCents: integer("amount_usd_cents").notNull(),
    status: text("status").$type<AutoTopUpChargeStatus>().notNull(),
    /** The provider's invoice of the charge, once it made one. */
    invoiceId: text("invoice_id"),
    /**
     * How many times the charge was asked of the provider, and when last: a retry waits for the last try's time, and a
     * try that finds no card frees the limit only when no other try started (ADR-0161).
     */
    attempts: integer("attempts").notNull(),
    attemptedAt: timestamp("attempted_at", { withTimezone: true }).notNull(),
    /** When it was settled as paid or failed; a paid charge counts toward the limit of this month (UTC). */
    settledAt: timestamp("settled_at", { withTimezone: true }),
    /** Who settled it: `system`, `provider:stripe` (its paid invoice) or `operator:<handle>` (never an email). */
    settledBy: text("settled_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("auto_top_up_charge_workspace_id_period_sequence_key").on(
      table.workspaceId,
      table.period,
      table.sequence,
    ),
    uniqueIndex("auto_top_up_charge_open_key")
      .on(table.workspaceId)
      .where(sql`${table.status} in ('pending', 'abandoned')`),
    check(
      "auto_top_up_charge_settled_at_check",
      sql`(${table.settledAt} is null) = (${table.status} in ('pending', 'abandoned')) and (${table.settledBy} is null) = (${table.settledAt} is null)`,
    ),
    check("auto_top_up_charge_credits_check", sql`${table.credits} > 0`),
    check("auto_top_up_charge_status_check", sql`${table.status} in ('pending', 'paid', 'failed', 'abandoned')`),
  ],
);

/** ADR-0160: the shares of the cycle's pool a warning goes out at; the closed list `credit_warning_threshold_check` repeats. */
export const CREDIT_WARNING_THRESHOLDS = [50, 80, 100] as const;
export type CreditWarningThreshold = (typeof CREDIT_WARNING_THRESHOLDS)[number];

/**
 * ADR-0160: each share of the cycle's pool the workspace reached, once per cycle. The unique index is what makes a
 * warning go out once, also when two sweeps see the same share at the same time.
 */
export const creditWarning = pgTable(
  "credit_warning",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id),
    cycleStartedAt: timestamp("cycle_started_at", { withTimezone: true }).notNull(),
    threshold: integer("threshold").$type<CreditWarningThreshold>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("credit_warning_workspace_id_cycle_started_at_threshold_key").on(
      table.workspaceId,
      table.cycleStartedAt,
      table.threshold,
    ),
    check("credit_warning_threshold_check", sql`${table.threshold} in (50, 80, 100)`),
  ],
);

/** #1369 (ADR-0164): what an agent's credit cap does once reached; the closed list `agent_credit_cap_mode_check` repeats. */
export const AGENT_CAP_MODES = ["hard", "warn"] as const;
export type AgentCapMode = (typeof AGENT_CAP_MODES)[number];

/**
 * #1369 (ADR-0164): an agent's credit caps, set by whoever manages Billing: in credits, per UTC day and per cycle of
 * the plan, each optional. `hard` refuses the agent's new Runs once a cap is reached; `warn` only records it. One row
 * per agent, changed in place: the log line of each change is its record.
 */
export const agentCreditCap = pgTable(
  "agent_credit_cap",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id),
    agentId: uuid("agent_id").notNull(),
    mode: text("mode").$type<AgentCapMode>().notNull(),
    dailyCredits: integer("daily_credits"),
    cycleCredits: integer("cycle_credits"),
    updatedBy: uuid("updated_by").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("agent_credit_cap_workspace_id_agent_id_key").on(table.workspaceId, table.agentId),
    foreignKey({
      name: "agent_credit_cap_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agent.workspaceId, agent.id],
    }),
    foreignKey({
      name: "agent_credit_cap_updated_by_fk",
      columns: [table.workspaceId, table.updatedBy],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    check("agent_credit_cap_mode_check", sql`${table.mode} in ('hard', 'warn')`),
    check(
      "agent_credit_cap_credits_check",
      sql`(${table.dailyCredits} is null or ${table.dailyCredits} > 0) and (${table.cycleCredits} is null or ${table.cycleCredits} > 0)`,
    ),
  ],
);

/**
 * #1370 (ADR-0165): the workspace spent more than its share of the cycle's pool in an hour, and its Routines' automatic
 * firings stopped until an Owner released them. The partial unique index keeps one pause open per workspace, so the
 * detector pauses (and warns) once, also when two sweeps see the same hour at the same time.
 */
export const spendPause = pgTable(
  "spend_pause",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id),
    spentMillicredits: millicredits("spent_millicredits").notNull(),
    poolMillicredits: millicredits("pool_millicredits").notNull(),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    releasedBy: uuid("released_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("spend_pause_workspace_id_open_key").on(table.workspaceId).where(sql`${table.releasedAt} is null`),
    index("spend_pause_workspace_id_released_at_idx").on(table.workspaceId, table.releasedAt),
    foreignKey({
      name: "spend_pause_released_by_fk",
      columns: [table.workspaceId, table.releasedBy],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }),
    check("spend_pause_released_check", sql`(${table.releasedAt} is null) = (${table.releasedBy} is null)`),
    check("spend_pause_amounts_check", sql`${table.spentMillicredits} >= 0 and ${table.poolMillicredits} > 0`),
  ],
);
