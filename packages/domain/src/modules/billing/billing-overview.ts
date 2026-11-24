import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import type { PaidPlan } from "../../ports/payment-provider.ts";
import { canSeeBilling } from "../policy/index.ts";
import { findStoredTotals } from "../storage/index.ts";
import { findBillingCustomer, type GrantView, listCreditGrants, readCreditBalance } from "./billing.repo.ts";
import { PLAN_CATALOG } from "./plan-catalog.ts";
import { findWorkspacePlan, type WorkspacePlanView } from "./workspace-plan.ts";

/** The plans the payment provider sells by checkout (ADR-0150), smallest first. */
const PAID_PLANS: readonly PaidPlan[] = ["starter", "growth", "scale"];

/** #1340: Manage → Billing, what the Owner reads of the workspace's plan, credits and storage. */
export type BillingOverview = Omit<WorkspacePlanView, "planChangedAt"> & {
  credits: {
    availableMillicredits: number;
    reservedMillicredits: number;
    /** Over the grants not expired yet: what they gave, and what of it was spent or is held. */
    grantedMillicredits: number;
    usedMillicredits: number;
  };
  grants: Array<Pick<GrantView, "kind" | "amountMillicredits" | "remainingMillicredits" | "expiresAt">>;
  storage: {
    storedFileBytes: number;
    storedFileBytesLimit: number | null;
    indexedChunks: number;
    indexedChunksLimit: number | null;
  };
  /** `null` without a payment provider: the operator sets the plan (ADR-0150). */
  payments: {
    customer: boolean;
    plans: Array<{ plan: PaidPlan; monthlyPriceUsdCents: number; credits: number }>;
  } | null;
};

/**
 * #1340: the workspace's plan and cycle, its credit balance, the grants in force and how much of them is used, and the
 * storage the latest snapshot measured against the plan's limits. Only whoever sees billing (an Owner, ADR-0146); the
 * others find nothing, as for a page that does not exist.
 */
export async function getBillingOverview(
  deps: Pick<Deps, "db" | "clock" | "payments">,
  auth: AuthContext,
): Promise<Result<BillingOverview, { code: "not_found" }>> {
  if (!canSeeBilling(auth)) return err({ code: "not_found" });
  const now = deps.clock.now();
  // One snapshot: the balance and the grants it is the sum of are read at the same instant.
  const ledger = await deps.db.transaction(
    async (tx) => ({
      balance: await readCreditBalance(tx, auth),
      grants: await listCreditGrants(tx, auth, { spendableAt: now }),
    }),
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
  const [plan, stored, customer] = await Promise.all([
    findWorkspacePlan(deps, auth),
    findStoredTotals(deps, auth),
    deps.payments === undefined ? null : findBillingCustomer(deps.db, auth, "stripe"),
  ]);
  // The workspace of a session exists: its row is never deleted (ADR-0024).
  if (plan === null) return err({ code: "not_found" });
  const terms = PLAN_CATALOG[plan.plan];
  const granted = ledger.grants.reduce((sum, grant) => sum + grant.amountMillicredits, 0);
  const remaining = ledger.grants.reduce((sum, grant) => sum + grant.remainingMillicredits, 0);
  return ok({
    plan: plan.plan,
    status: plan.status,
    cycleStartedAt: plan.cycleStartedAt,
    cycleEndsAt: plan.cycleEndsAt,
    pastDueSince: plan.pastDueSince,
    credits: {
      availableMillicredits: ledger.balance?.availableMillicredits ?? 0,
      reservedMillicredits: ledger.balance?.reservedMillicredits ?? 0,
      grantedMillicredits: granted,
      usedMillicredits: granted - remaining,
    },
    grants: ledger.grants.map(({ kind, amountMillicredits, remainingMillicredits, expiresAt }) => ({
      kind,
      amountMillicredits,
      remainingMillicredits,
      expiresAt,
    })),
    storage: {
      ...stored,
      storedFileBytesLimit: terms.storedFileBytesLimit,
      indexedChunksLimit: terms.indexedChunksLimit,
    },
    payments:
      deps.payments === undefined
        ? null
        : {
            customer: customer !== null,
            plans: PAID_PLANS.map((paid) => {
              const { monthlyPriceUsdCents, cycleGrant } = PLAN_CATALOG[paid];
              // The paid plans of the catalog all have a price and a cycle grant (plan-catalog.unit.test.ts).
              if (monthlyPriceUsdCents === null || cycleGrant === null) throw new Error(`${paid} is not sold`);
              return { plan: paid, monthlyPriceUsdCents, credits: cycleGrant.credits };
            }),
          },
  });
}
