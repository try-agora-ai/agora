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
import { workspace } from "../identity/index.ts";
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
