import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { holdWorkspaceRow } from "../identity/index.ts";
import type { PlanFacts } from "../policy/index.ts";
import { findStoredTotals } from "../storage/index.ts";
import {
  dangerouslyListPlansPastDueSince,
  hasCreditGrant,
  hasTrialGrant,
  insertPlanChange,
  insertWorkspacePlan,
  listPlanChanges,
  lockWorkspacePlan,
  type PlanChangeRow,
  type PlanRow,
  readWorkspacePlan,
  updateWorkspacePlan,
} from "./billing.repo.ts";
import { type CreditEntryCounts, grantCredits, type LedgerError } from "./credit-ledger.ts";
import { type PlanId, type PlanStatus, planFactsOf } from "./plan-catalog.ts";
import { nextPlanState, type PlanFact, type PlanGrant } from "./plan-transitions.ts";

// ADR-0149: the workspace's plan changes under the lock of its row, with a history row for each change, and then the
// cycle's credits are granted through the ledger (ADR-0146), keyed by the cycle: setting the plan again grants nothing,
// and it also grants a cycle whose grant failed after the change committed. ADR-0152: every change, whoever tells it,
// is decided by `nextPlanState` and written by `applyPlanFact`.

type PlanDeps = Pick<Deps, "db" | "clock" | "logger">;

export type WorkspacePlanView = {
  plan: PlanId;
  status: PlanStatus;
  /** `null` on the `internal` plan of a workspace the operator never set one for. */
  cycleStartedAt: Date | null;
  cycleEndsAt: Date | null;
  /** ADR-0152: when a failed payment made the plan past due; `null` unless it is `past_due` or `held`. */
  pastDueSince: Date | null;
  /** ADR-0152: when a paid plan change moved the plan within the cycle; `null` on the plan the cycle started on. */
  planChangedAt: Date | null;
};

/** Who changed a plan, for the counter of plan transitions: never the operator's handle. */
export type PlanChangeSource = "operator" | "stripe" | "system";

/** A change of the plan's status, for the counter of plan transitions; `from` is `null` on the first plan. */
export type PlanStatusChange = { from: PlanStatus | null; to: PlanStatus };

export type AppliedPlanFact = {
  changed: boolean;
  /** The fact belongs to a cycle the workspace has not opened yet; the provider is to tell it again. */
  tooEarly: boolean;
  /** The plan after the fact; `null` when the workspace still has none. */
  plan: PlanRow | null;
  statusChange: PlanStatusChange | null;
  grantedMillicredits: number;
  entries: CreditEntryCounts;
};

/**
 * ADR-0152: applies one fact to the workspace's plan. Under the lock of its row, `nextPlanState` decides and the change
 * is written with a history row by `actor`; after the commit the grant it asks for passes through the ledger once, by
 * its key (ADR-0149: a grant that failed after the change is made when the fact is told again).
 */
export async function applyPlanFact(
  deps: PlanDeps,
  scope: WorkspaceScope,
  fact: PlanFact,
  input: { actor: string; source: PlanChangeSource },
): Promise<Result<AppliedPlanFact, { code: "workspace_not_found" } | LedgerError>> {
  const now = deps.clock.now();
  const outcome = await deps.db.transaction(async (tx) => {
    if (!(await holdWorkspaceRow(tx, scope))) return null;
    // Twice at most: a first plan inserted meanwhile by another transaction is locked and decided on again.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const current = await lockWorkspacePlan(tx, scope);
      const transition = nextPlanState(current, fact);
      const next = transition.next;
      if (next === null) return { current, transition, after: current };
      if (current === null) {
        if (!(await insertWorkspacePlan(tx, scope, next, now))) continue;
      } else {
        await updateWorkspacePlan(tx, scope, next, now);
      }
      const { pastDueSince: _, planChangedAt: __, ...history } = next;
      await insertPlanChange(tx, scope, {
        ...history,
        previousPlan: current?.plan ?? null,
        changedBy: input.actor,
        changedAt: now,
      });
      return { current, transition, after: next };
    }
    throw new Error("the workspace's first plan was neither inserted nor found");
  });
  if (!outcome) return err({ code: "workspace_not_found" });
  const { current, transition, after } = outcome;
  const changed = transition.next !== null;
  const statusChange =
    changed && after !== null && (current === null || current.status !== after.status || current.plan !== after.plan)
      ? { from: current?.status ?? null, to: after.status }
      : null;
  if (changed && after !== null) {
    // ADR-0014: ids, plan names and who changed it by kind, never the operator.
    deps.logger.info("workspace plan changed", {
      workspaceId: toPublicId("workspace", scope.workspaceId),
      previousPlan: current?.plan ?? null,
      plan: after.plan,
      previousStatus: current?.status ?? null,
      status: after.status,
      source: input.source,
    });
  }
  const done = { changed, tooEarly: transition.tooEarly, plan: after, statusChange };
  if (transition.grant === null) return ok({ ...done, grantedMillicredits: 0, entries: {} });
  const granted = await grantOnce(deps, scope, transition.grant, sourceOf(fact), input.actor);
  if (!granted.ok) return granted;
  return ok({ ...done, ...granted.value });
}

/** The grant's `source` in the ledger: the invoice when one paid it, the plan otherwise. */
const sourceOf = (fact: PlanFact) =>
  (fact.kind === "cycle_paid" || fact.kind === "plan_change_paid" ? fact.invoiceId : undefined) ?? "plan";

/**
 * Sets the workspace's plan: a new plan, or the same plan after its cycle ended, starts a cycle now and is recorded
 * with `actor`; the same plan within its cycle changes nothing, unless it lifts a hold. Either way the current cycle's
 * credits are granted once.
 */
export async function setWorkspacePlan(
  deps: PlanDeps,
  scope: WorkspaceScope,
  input: { plan: PlanId; actor: string },
): Promise<
  Result<
    {
      changed: boolean;
      plan: WorkspacePlanView;
      statusChange: PlanStatusChange | null;
      grantedMillicredits: number;
      entries: CreditEntryCounts;
    },
    { code: "workspace_not_found" } | LedgerError
  >
> {
  const applied = await applyPlanFact(
    deps,
    scope,
    { kind: "operator_set", plan: input.plan, at: deps.clock.now() },
    { actor: input.actor, source: "operator" },
  );
  if (!applied.ok) return applied;
  const { plan, changed, statusChange, grantedMillicredits, entries } = applied.value;
  if (plan === null) throw new Error("the operator's plan was not written");
  return ok({ changed, plan, statusChange, grantedMillicredits, entries });
}

/**
 * ADR-0152: the grace sweep. A plan past due for `graceMs` or longer is held, with a history row by the system; each
 * workspace in its own transaction. The status changes, for the counter of plan transitions.
 */
export async function holdOverduePlans(
  deps: PlanDeps,
  input: { graceMs: number },
): Promise<{ statusChanges: PlanStatusChange[] }> {
  const now = deps.clock.now();
  const workspaceIds = await dangerouslyListPlansPastDueSince(deps.db, new Date(now.getTime() - input.graceMs));
  const statusChanges: PlanStatusChange[] = [];
  for (const workspaceId of workspaceIds) {
    const applied = await applyPlanFact(
      deps,
      { workspaceId },
      { kind: "grace_over", graceMs: input.graceMs, at: now },
      { actor: "system", source: "system" },
    );
    if (applied.ok && applied.value.statusChange) statusChanges.push(applied.value.statusChange);
  }
  return { statusChanges };
}

/**
 * A plan's grant under its key: granted once however often it is asked. A grant already made is not made again, nor
 * checked against the balance's limit: its terms were those of the day it was made.
 */
async function grantOnce(deps: PlanDeps, scope: WorkspaceScope, grant: PlanGrant, source: string, actor: string) {
  // ADR-0157: the Trial is granted once per workspace, also when it was granted under a cycle's key before.
  const already =
    grant.plan === "trial"
      ? await hasTrialGrant(deps.db, scope, grant.idempotencyKey)
      : await hasCreditGrant(deps.db, scope, grant.idempotencyKey);
  if (already) return ok({ grantedMillicredits: 0, entries: {} });
  const granted = await grantCredits(deps, scope, {
    kind: grant.kind,
    amountMillicredits: grant.millicredits,
    expiresAt: grant.expiresAt,
    source,
    actor,
    idempotencyKey: grant.idempotencyKey,
  });
  if (!granted.ok) return granted;
  const entries = granted.value.entries;
  return ok({ grantedMillicredits: entries.grant ? grant.millicredits : 0, entries });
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

const noPlan: WorkspacePlanView = {
  plan: "internal",
  status: "active",
  cycleStartedAt: null,
  cycleEndsAt: null,
  pastDueSince: null,
  planChangedAt: null,
};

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
