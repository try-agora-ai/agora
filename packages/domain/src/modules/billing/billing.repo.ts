import { and, asc, eq, gt, isNull, lte, or, sql } from "drizzle-orm";
import { union } from "drizzle-orm/pg-core";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import {
  billingCustomer,
  type CreditEntryKind,
  type CreditGrantKind,
  creditBalance,
  creditEntry,
  creditGrant,
  workspacePlan,
  workspacePlanChange,
} from "./billing.schema.ts";
import type { PlanId } from "./plan-catalog.ts";
import type { PlanState } from "./plan-transitions.ts";

export type BalanceRow = { availableMillicredits: number; reservedMillicredits: number };

/**
 * The workspace's balance row, created at zero on first use, locked `FOR UPDATE` until the transaction ends. ADR-0146:
 * every ledger movement takes this lock first, and after the Room's when it holds both.
 */
export async function lockCreditBalance(tx: Tx, scope: WorkspaceScope, now: Date): Promise<BalanceRow> {
  await tx
    .insert(creditBalance)
    .values({
      id: uuidv7(now),
      workspaceId: scope.workspaceId,
      availableMillicredits: 0,
      reservedMillicredits: 0,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing({ target: creditBalance.workspaceId });
  const [row] = await tx
    .select({
      availableMillicredits: creditBalance.availableMillicredits,
      reservedMillicredits: creditBalance.reservedMillicredits,
    })
    .from(creditBalance)
    .where(inWorkspace(creditBalance.workspaceId, scope))
    .for("update");
  if (!row) throw new Error("credit balance row missing after insert");
  return row;
}

/** Writes the projection the caller computed under the lock. */
export async function writeCreditBalance(tx: Tx, scope: WorkspaceScope, balance: BalanceRow, now: Date) {
  await tx
    .update(creditBalance)
    .set({ ...balance, updatedAt: now })
    .where(inWorkspace(creditBalance.workspaceId, scope));
}

/** The balance as last written, or `null` when the workspace never had a movement. */
export async function readCreditBalance(db: Db | Tx, scope: WorkspaceScope): Promise<BalanceRow | null> {
  const [row] = await db
    .select({
      availableMillicredits: creditBalance.availableMillicredits,
      reservedMillicredits: creditBalance.reservedMillicredits,
    })
    .from(creditBalance)
    .where(inWorkspace(creditBalance.workspaceId, scope));
  return row ?? null;
}

export type NewGrant = {
  kind: CreditGrantKind;
  amountMillicredits: number;
  expiresAt: Date | null;
  priority: number;
  source: string;
  grantedBy: string;
  idempotencyKey: string;
};

/** Inserts the grant; `null` when the workspace already has a grant with this key. */
export async function insertCreditGrant(
  tx: Tx,
  scope: WorkspaceScope,
  grant: NewGrant,
  now: Date,
): Promise<{ id: string } | null> {
  const [row] = await tx
    .insert(creditGrant)
    .values({ id: uuidv7(now), workspaceId: scope.workspaceId, ...grant, createdAt: now })
    .onConflictDoNothing({ target: [creditGrant.workspaceId, creditGrant.idempotencyKey] })
    .returning({ id: creditGrant.id });
  return row ?? null;
}

export type GrantView = {
  id: string;
  kind: CreditGrantKind;
  amountMillicredits: number;
  remainingMillicredits: number;
  expiresAt: Date | null;
  priority: number;
  grantedBy: string;
  createdAt: Date;
};

const remaining = sql<string>`coalesce(sum(${creditEntry.amountMillicredits}), 0)`;

/**
 * The workspace's grants with what is left of each, in the order credits are spent (ADR-0146): the one that expires
 * first, a grant without expiry last; then the lower priority; then the older.
 */
export async function listCreditGrants(
  db: Db | Tx,
  scope: WorkspaceScope,
  filter: { spendableAt?: Date; dueAt?: Date } = {},
): Promise<GrantView[]> {
  const rows = await db
    .select({
      id: creditGrant.id,
      kind: creditGrant.kind,
      amountMillicredits: creditGrant.amountMillicredits,
      remaining,
      expiresAt: creditGrant.expiresAt,
      priority: creditGrant.priority,
      grantedBy: creditGrant.grantedBy,
      createdAt: creditGrant.createdAt,
    })
    .from(creditGrant)
    .leftJoin(
      creditEntry,
      and(eq(creditEntry.workspaceId, creditGrant.workspaceId), eq(creditEntry.grantId, creditGrant.id)),
    )
    .where(
      and(
        inWorkspace(creditGrant.workspaceId, scope),
        filter.spendableAt && or(isNull(creditGrant.expiresAt), gt(creditGrant.expiresAt, filter.spendableAt)),
        filter.dueAt && lte(creditGrant.expiresAt, filter.dueAt),
      ),
    )
    .groupBy(creditGrant.id)
    .orderBy(
      sql`${creditGrant.expiresAt} asc nulls last`,
      asc(creditGrant.priority),
      asc(creditGrant.createdAt),
      asc(creditGrant.id),
    );
  return rows.map(({ remaining: left, ...row }) => ({ ...row, remainingMillicredits: Number(left) }));
}

export type NewEntry = {
  grantId: string;
  kind: CreditEntryKind;
  amountMillicredits: number;
  idempotencyKey: string;
  actor: string;
  reason: string | null;
};

export async function insertCreditEntries(tx: Tx, scope: WorkspaceScope, entries: NewEntry[], now: Date) {
  if (entries.length === 0) return;
  await tx
    .insert(creditEntry)
    .values(entries.map((entry) => ({ id: uuidv7(now), workspaceId: scope.workspaceId, ...entry, createdAt: now })));
}

export type EntryRow = { grantId: string; amountMillicredits: number; expiresAt: Date | null };

/** The rows of one movement (a kind and its key), with the expiry of the grant each touched. */
export async function findCreditEntries(
  db: Db | Tx,
  scope: WorkspaceScope,
  kind: CreditEntryKind,
  idempotencyKey: string,
): Promise<EntryRow[]> {
  return db
    .select({
      grantId: creditEntry.grantId,
      amountMillicredits: creditEntry.amountMillicredits,
      expiresAt: creditGrant.expiresAt,
    })
    .from(creditEntry)
    .innerJoin(
      creditGrant,
      and(eq(creditGrant.workspaceId, creditEntry.workspaceId), eq(creditGrant.id, creditEntry.grantId)),
    )
    .where(
      and(
        inWorkspace(creditEntry.workspaceId, scope),
        eq(creditEntry.kind, kind),
        eq(creditEntry.idempotencyKey, idempotencyKey),
      ),
    )
    .orderBy(asc(creditEntry.id));
}

/** The ledger's own sums for one workspace: what the projection must equal. */
export async function sumCreditEntries(db: Db | Tx, scope: WorkspaceScope): Promise<BalanceRow> {
  const [row] = await db
    .select({
      available: sql<string>`coalesce(sum(${creditEntry.amountMillicredits}), 0)`,
      reserved: sql<string>`coalesce(-sum(${creditEntry.amountMillicredits}) filter (where ${creditEntry.kind} in ('reserve', 'release')), 0)`,
    })
    .from(creditEntry)
    .where(inWorkspace(creditEntry.workspaceId, scope));
  return { availableMillicredits: Number(row?.available ?? 0), reservedMillicredits: Number(row?.reserved ?? 0) };
}

/**
 * ADR-0146: crosses workspaces on purpose, for the system's sweeps. The workspaces with a balance row or a ledger entry,
 * after `after`, by id; each is then handled within its own scope. A ledger whose projection row is gone is listed too.
 */
export async function dangerouslyListCreditWorkspaces(db: Db, after: string | undefined, limit: number) {
  const afterBalance = after === undefined ? undefined : gt(creditBalance.workspaceId, after);
  const afterEntry = after === undefined ? undefined : gt(creditEntry.workspaceId, after);
  const rows = await union(
    db.select({ workspaceId: creditBalance.workspaceId }).from(creditBalance).where(afterBalance),
    db.selectDistinct({ workspaceId: creditEntry.workspaceId }).from(creditEntry).where(afterEntry),
  )
    .orderBy(asc(sql`workspace_id`))
    .limit(limit);
  return rows.map((row) => row.workspaceId);
}

/**
 * ADR-0146: crosses workspaces on purpose, for the expiry sweep: the workspaces with a grant past its expiry that still
 * has credits left.
 */
export async function dangerouslyListWorkspacesWithDueGrants(db: Db, now: Date): Promise<string[]> {
  const rows = await db
    .selectDistinct({ workspaceId: creditGrant.workspaceId })
    .from(creditGrant)
    .where(
      and(
        lte(creditGrant.expiresAt, now),
        sql`(select coalesce(sum(${creditEntry.amountMillicredits}), 0) from ${creditEntry} where ${creditEntry.workspaceId} = ${creditGrant.workspaceId} and ${creditEntry.grantId} = ${creditGrant.id}) > 0`,
      ),
    );
  return rows.map((row) => row.workspaceId);
}

export type PlanRow = PlanState;

/**
 * ADR-0149: the workspace's plan row locked (`FOR UPDATE`) until the transaction ends, or `null` when it has none
 * (the `internal` plan).
 */
export async function lockWorkspacePlan(tx: Tx, scope: WorkspaceScope): Promise<PlanRow | null> {
  const [row] = await tx
    .select(planColumns)
    .from(workspacePlan)
    .where(inWorkspace(workspacePlan.workspaceId, scope))
    .for("update");
  return row ?? null;
}

/**
 * Writes `plan` as the workspace's first; `false` when a concurrent first insert won, which this waited to commit: the
 * caller locks that row and decides again.
 */
export async function insertWorkspacePlan(tx: Tx, scope: WorkspaceScope, plan: PlanRow, now: Date): Promise<boolean> {
  const [inserted] = await tx
    .insert(workspacePlan)
    .values({ id: uuidv7(now), workspaceId: scope.workspaceId, ...plan, createdAt: now, updatedAt: now })
    .onConflictDoNothing({ target: workspacePlan.workspaceId })
    .returning({ id: workspacePlan.id });
  return inserted !== undefined;
}

export async function updateWorkspacePlan(tx: Tx, scope: WorkspaceScope, plan: PlanRow, now: Date) {
  await tx
    .update(workspacePlan)
    .set({ ...plan, updatedAt: now })
    .where(inWorkspace(workspacePlan.workspaceId, scope));
}

/** The workspace's plan row, or `null` when the operator never set one. */
export async function readWorkspacePlan(db: Db | Tx, scope: WorkspaceScope): Promise<PlanRow | null> {
  const [row] = await db.select(planColumns).from(workspacePlan).where(inWorkspace(workspacePlan.workspaceId, scope));
  return row ?? null;
}

export type PlanChangeRow = Omit<PlanRow, "pastDueSince" | "planChangedAt"> & {
  previousPlan: PlanId | null;
  changedBy: string;
  changedAt: Date;
};

export async function insertPlanChange(tx: Tx, scope: WorkspaceScope, change: PlanChangeRow) {
  const { changedAt, ...rest } = change;
  await tx
    .insert(workspacePlanChange)
    .values({ id: uuidv7(changedAt), workspaceId: scope.workspaceId, ...rest, createdAt: changedAt });
}

/** The workspace's plan changes, oldest first. */
export async function listPlanChanges(db: Db | Tx, scope: WorkspaceScope): Promise<PlanChangeRow[]> {
  return db
    .select({
      previousPlan: workspacePlanChange.previousPlan,
      plan: workspacePlanChange.plan,
      status: workspacePlanChange.status,
      cycleStartedAt: workspacePlanChange.cycleStartedAt,
      cycleEndsAt: workspacePlanChange.cycleEndsAt,
      changedBy: workspacePlanChange.changedBy,
      changedAt: workspacePlanChange.createdAt,
    })
    .from(workspacePlanChange)
    .where(inWorkspace(workspacePlanChange.workspaceId, scope))
    .orderBy(asc(workspacePlanChange.createdAt), asc(workspacePlanChange.id));
}

const planColumns = {
  plan: workspacePlan.plan,
  status: workspacePlan.status,
  cycleStartedAt: workspacePlan.cycleStartedAt,
  cycleEndsAt: workspacePlan.cycleEndsAt,
  pastDueSince: workspacePlan.pastDueSince,
  planChangedAt: workspacePlan.planChangedAt,
};

/**
 * ADR-0157: whether the workspace was ever granted the Trial's credits: under the one trial key, or under a Trial
 * cycle's key (`plan_cycle:trial:…`), as the operator granted it before.
 */
export async function hasTrialGrant(db: Db | Tx, scope: WorkspaceScope, trialKey: string): Promise<boolean> {
  const [row] = await db
    .select({ id: creditGrant.id })
    .from(creditGrant)
    .where(
      and(
        inWorkspace(creditGrant.workspaceId, scope),
        or(eq(creditGrant.idempotencyKey, trialKey), sql`${creditGrant.idempotencyKey} like 'plan_cycle:trial:%'`),
      ),
    );
  return row !== undefined;
}

/** Whether the workspace already has the grant of this key (ADR-0149: a plan's cycle is granted once). */
export async function hasCreditGrant(db: Db | Tx, scope: WorkspaceScope, idempotencyKey: string): Promise<boolean> {
  const [row] = await db
    .select({ id: creditGrant.id })
    .from(creditGrant)
    .where(and(inWorkspace(creditGrant.workspaceId, scope), eq(creditGrant.idempotencyKey, idempotencyKey)));
  return row !== undefined;
}

/** ADR-0150: the provider's customer of the workspace, or `null` before its first checkout. */
export async function findBillingCustomer(
  db: Db | Tx,
  scope: WorkspaceScope,
  provider: "stripe",
): Promise<string | null> {
  const [row] = await db
    .select({ customerId: billingCustomer.customerId })
    .from(billingCustomer)
    .where(and(inWorkspace(billingCustomer.workspaceId, scope), eq(billingCustomer.provider, provider)));
  return row?.customerId ?? null;
}

/** Links the workspace to the provider's customer; a workspace already linked keeps the customer it has. */
export async function insertBillingCustomer(
  db: Db | Tx,
  scope: WorkspaceScope,
  customer: { provider: "stripe"; customerId: string },
  now: Date,
) {
  await db
    .insert(billingCustomer)
    .values({ id: uuidv7(now), workspaceId: scope.workspaceId, ...customer, createdAt: now })
    .onConflictDoNothing();
}

/**
 * Crosses workspaces on purpose: a webhook of the payment provider carries no session, only the customer, and this
 * row is the one way from a customer to its workspace (ADR-0150). `null` for a customer that is not ours.
 */
export async function dangerouslyFindWorkspaceOfCustomer(
  db: Db,
  customer: { provider: "stripe"; customerId: string },
): Promise<string | null> {
  const [row] = await db
    .select({ workspaceId: billingCustomer.workspaceId })
    .from(billingCustomer)
    .where(and(eq(billingCustomer.provider, customer.provider), eq(billingCustomer.customerId, customer.customerId)));
  return row?.workspaceId ?? null;
}

/**
 * ADR-0152: crosses workspaces on purpose, for the grace sweep: the workspaces whose plan has been past due since
 * `since` or before.
 */
export async function dangerouslyListPlansPastDueSince(db: Db, since: Date): Promise<string[]> {
  const rows = await db
    .select({ workspaceId: workspacePlan.workspaceId })
    .from(workspacePlan)
    .where(and(eq(workspacePlan.status, "past_due"), lte(workspacePlan.pastDueSince, since)));
  return rows.map((row) => row.workspaceId);
}
