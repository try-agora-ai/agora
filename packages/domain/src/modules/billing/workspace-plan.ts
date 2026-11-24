import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { holdWorkspaceRow } from "../identity/index.ts";
import type { PlanFacts } from "../policy/index.ts";
import { findStoredTotals } from "../storage/index.ts";
import {
  hasCreditGrant,
  insertOrLockWorkspacePlan,
  insertPlanChange,
  listPlanChanges,
  type PlanChangeRow,
  type PlanRow,
  readWorkspacePlan,
  updateWorkspacePlan,
} from "./billing.repo.ts";
import { type CreditEntryCounts, grantCredits, type LedgerError } from "./credit-ledger.ts";
import { PLAN_CATALOG, type PlanId, type PlanStatus, planFactsOf } from "./plan-catalog.ts";

// ADR-0149: the workspace's plan changes under the lock of its row, with a history row for each change, and then the
// cycle's credits are granted through the ledger (ADR-0146), keyed by the cycle: setting the plan again grants nothing,
// and it also grants a cycle whose grant failed after the change committed.

type PlanDeps = Pick<Deps, "db" | "clock" | "logger">;

export type WorkspacePlanView = {
  plan: PlanId;
  status: PlanStatus;
  /** `null` on the `internal` plan of a workspace the operator never set one for. */
  cycleStartedAt: Date | null;
  cycleEndsAt: Date | null;
};

const MILLICREDITS_PER_CREDIT = 1_000;

/**
 * Sets the workspace's plan: a new plan, or the same plan after its cycle ended, starts a cycle now and is recorded
 * with `actor`; the same plan within its cycle changes nothing. Either way the current cycle's credits are granted
 * once.
 */
export async function setWorkspacePlan(
  deps: PlanDeps,
  scope: WorkspaceScope,
  input: { plan: PlanId; actor: string },
): Promise<
  Result<
    { changed: boolean; plan: WorkspacePlanView; grantedMillicredits: number; entries: CreditEntryCounts },
    { code: "workspace_not_found" } | LedgerError
  >
> {
  const now = deps.clock.now();
  const terms = PLAN_CATALOG[input.plan];
  const next: PlanRow = {
    plan: input.plan,
    status: terms.startsAs,
    cycleStartedAt: now,
    cycleEndsAt: terms.cycleEnd(now),
  };
  const outcome = await deps.db.transaction(async (tx) => {
    if (!(await holdWorkspaceRow(tx, scope))) return null;
    const { created, row } = await insertOrLockWorkspacePlan(tx, scope, next, now);
    if (!created && row.plan === input.plan && row.cycleEndsAt > now) {
      return { changed: false, current: row, previousPlan: row.plan };
    }
    if (!created) await updateWorkspacePlan(tx, scope, next, now);
    const previousPlan = created ? null : row.plan;
    await insertPlanChange(tx, scope, { ...next, previousPlan, changedBy: input.actor, changedAt: now });
    return { changed: true, current: next, previousPlan };
  });
  if (!outcome) return err({ code: "workspace_not_found" });
  if (outcome.changed) {
    // ADR-0014: ids and plan names only, never the operator.
    deps.logger.info("workspace plan changed", {
      workspaceId: toPublicId("workspace", scope.workspaceId),
      previousPlan: outcome.previousPlan,
      plan: outcome.current.plan,
      status: outcome.current.status,
    });
  }

  const cycle = outcome.current;
  const granted = await grantOnce(deps, scope, {
    plan: cycle.plan,
    idempotencyKey: cycleKey(cycle.plan, cycle.cycleStartedAt),
    source: "plan",
    expiresAt: cycle.cycleEndsAt,
    actor: input.actor,
  });
  if (!granted.ok) return granted;
  return ok({ changed: outcome.changed, plan: outcome.current, ...granted.value });
}

/** The key of a plan's cycle grant, whoever started the cycle: the operator or a paid invoice. */
const cycleKey = (plan: PlanId, start: Date) => `plan_cycle:${plan}:${start.toISOString()}`;

/**
 * ADR-0150: an invoice the payment provider says is paid puts the workspace on its plan, with the invoice's period as
 * the cycle, and grants the cycle's credits once, keyed by the plan and the invoice's period as the operator's cycle is: the same
 * invoice told twice, or by two events, grants once, and so does the operator setting the same plan in that cycle. An invoice whose period starts no later than the current cycle's (repeated, or older and arriving
 * late) does not move the plan; its credits are still granted once while its period lasts.
 */
export async function applyPaidInvoice(
  deps: PlanDeps,
  scope: WorkspaceScope,
  input: { plan: PlanId; invoiceId: string; periodStart: Date; periodEnd: Date; actor: string },
): Promise<
  Result<
    { changed: boolean; grantedMillicredits: number; entries: CreditEntryCounts },
    { code: "workspace_not_found" } | LedgerError
  >
> {
  const now = deps.clock.now();
  const next: PlanRow = {
    plan: input.plan,
    status: "active",
    cycleStartedAt: input.periodStart,
    cycleEndsAt: input.periodEnd,
  };
  const outcome = await deps.db.transaction(async (tx) => {
    if (!(await holdWorkspaceRow(tx, scope))) return null;
    const { created, row } = await insertOrLockWorkspacePlan(tx, scope, next, now);
    if (!created && row.cycleStartedAt >= input.periodStart) return { changed: false, previousPlan: row.plan };
    if (!created) await updateWorkspacePlan(tx, scope, next, now);
    const previousPlan = created ? null : row.plan;
    await insertPlanChange(tx, scope, { ...next, previousPlan, changedBy: input.actor, changedAt: now });
    return { changed: true, previousPlan };
  });
  if (!outcome) return err({ code: "workspace_not_found" });
  if (outcome.changed) {
    deps.logger.info("workspace plan changed", {
      workspaceId: toPublicId("workspace", scope.workspaceId),
      previousPlan: outcome.previousPlan,
      plan: next.plan,
      status: next.status,
    });
  }
  // A period already over grants nothing: its credits would expire as they enter.
  if (input.periodEnd <= now) return ok({ changed: outcome.changed, grantedMillicredits: 0, entries: {} });
  const granted = await grantOnce(deps, scope, {
    plan: input.plan,
    // The same key as the operator's for this cycle (ADR-0149): `ops:plan set` on the plan the invoice started grants
    // nothing more, and the invoice's two events, or one repeated, grant once.
    idempotencyKey: cycleKey(input.plan, input.periodStart),
    source: input.invoiceId,
    expiresAt: input.periodEnd,
    actor: input.actor,
  });
  if (!granted.ok) return granted;
  return ok({ changed: outcome.changed, ...granted.value });
}

/**
 * The plan's cycle grant under `idempotencyKey`: granted once however often it is asked. A grant already made is not
 * made again, nor checked against today's catalog or the balance's limit: its terms were those of the day it was made.
 */
async function grantOnce(
  deps: PlanDeps,
  scope: WorkspaceScope,
  input: { plan: PlanId; idempotencyKey: string; source: string; expiresAt: Date; actor: string },
) {
  const grant = PLAN_CATALOG[input.plan].cycleGrant;
  if (!grant) return ok({ grantedMillicredits: 0, entries: {} });
  if (await hasCreditGrant(deps.db, scope, input.idempotencyKey)) return ok({ grantedMillicredits: 0, entries: {} });
  const amountMillicredits = grant.credits * MILLICREDITS_PER_CREDIT;
  const granted = await grantCredits(deps, scope, {
    kind: grant.kind,
    amountMillicredits,
    expiresAt: input.expiresAt,
    source: input.source,
    actor: input.actor,
    idempotencyKey: input.idempotencyKey,
  });
  if (!granted.ok) return granted;
  const entries = granted.value.entries;
  return ok({ grantedMillicredits: entries.grant ? amountMillicredits : 0, entries });
}

/**
 * The workspace's plan and its history, oldest first; the `internal` plan without a cycle when the operator never set
 * one. `null` when there is no workspace.
 */
export async function findWorkspacePlan(
  deps: Pick<Deps, "db">,
  scope: WorkspaceScope,
): Promise<(WorkspacePlanView & { changes: PlanChangeRow[] }) | null> {
  return deps.db.transaction(
    async (tx) => {
      if (!(await holdWorkspaceRow(tx, scope))) return null;
      const row = await readWorkspacePlan(tx, scope);
      return { ...(row ?? noPlan), changes: await listPlanChanges(tx, scope) };
    },
    { isolationLevel: "repeatable read" },
  );
}

const noPlan: WorkspacePlanView = { plan: "internal", status: "active", cycleStartedAt: null, cycleEndsAt: null };

/**
 * The facts `canUseModel`, `canStoreFile` and `canIndexKnowledge` decide on, read at each decision so a plan change
 * counts at once; `undefined` when the workspace does not exist, so a mistyped id never reads as "no limit".
 */
export async function findPlanFacts(deps: Pick<Deps, "db">, scope: WorkspaceScope): Promise<PlanFacts | undefined> {
  const plan = await deps.db.transaction(async (tx) => {
    if (!(await holdWorkspaceRow(tx, scope))) return undefined;
    return (await readWorkspacePlan(tx, scope))?.plan ?? noPlan.plan;
  });
  if (plan === undefined) return undefined;
  return planFactsOf(plan, await findStoredTotals(deps, scope));
}
