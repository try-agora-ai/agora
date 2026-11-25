import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import type { PaidPlan } from "../../ports/payment-provider.ts";
import { canManageBilling, canSeeBilling } from "../policy/index.ts";
import { findStoredTotals } from "../storage/index.ts";
import {
  findBillingCustomer,
  findOpenAutoTopUpCharge,
  type GrantView,
  listCreditGrants,
  readCreditBalance,
} from "./billing.repo.ts";
import { selectPlanGrantIds } from "./billing-overview.repo.ts";
import { cyclePoolOf } from "./credit-warnings.ts";
import { PLAN_CATALOG } from "./plan-catalog.ts";
import { coversNewRun } from "./usage-debits.ts";
import { findWorkspacePlan, type WorkspacePlanView } from "./workspace-plan.ts";

/** The plans the payment provider sells by checkout (ADR-0150), smallest first. */
const PAID_PLANS: readonly PaidPlan[] = ["starter", "growth", "scale"];

/** #1340: Manage → Billing, what an Owner or a Manager (#1378) reads of the workspace's plan, credits and storage. */
export type BillingOverview = Omit<WorkspacePlanView, "planChangedAt"> & {
  credits: {
    availableMillicredits: number;
    reservedMillicredits: number;
    /**
     * The cycle's pool: what the plan's grants of the current cycle gave (the cycle's grant and a paid upgrade's, which
     * expire with it), and what of it was spent or is held. A top-up or an adjustment is not part of it.
     */
    cycleGrantedMillicredits: number;
    cycleUsedMillicredits: number;
    /** ADR-0157: whether the credits cover a new Run, by the admission's rule (ADR-0151); always true in shadow. */
    coversNewRun: boolean;
  };
  grants: Array<Pick<GrantView, "kind" | "amountMillicredits" | "remainingMillicredits" | "expiresAt">>;
  storage: {
    storedFileBytes: number;
    storedFileBytesLimit: number | null;
    indexedChunks: number;
    indexedChunksLimit: number | null;
  };
  /** #1378: whether the reader handles payment (`canManageBilling`, an Owner); a Manager reads no payment data. */
  canManagePayments: boolean;
  /** `null` without a payment provider (the operator sets the plan, ADR-0150), or for whoever does not handle payment. */
  payments: {
    customer: boolean;
    /** The paid plan of the workspace's live subscription at the provider; `null` without one (ADR-0152). */
    subscribedPlan: PaidPlan | null;
    /** ADR-0161: a charge whose fate the provider never told holds the automatic top-up until it is settled. */
    autoTopUpHeld: boolean;
    plans: Array<{ plan: PaidPlan; monthlyPriceUsdCents: number; credits: number }>;
  } | null;
};

/**
 * #1340: the workspace's plan and cycle, its credit balance, the grants in force and how much of them is used, and the
 * storage the latest snapshot measured against the plan's limits. Only whoever sees billing (an Owner or a Manager,
 * #1378); the others find nothing, as for a page that does not exist. The payment data only for an Owner.
 */
export async function getBillingOverview(
  deps: Pick<Deps, "db" | "clock" | "payments" | "billing">,
  auth: AuthContext,
): Promise<Result<BillingOverview, { code: "not_found" }>> {
  if (!canSeeBilling(auth)) return err({ code: "not_found" });
  // #1378: without payment, the provider is never asked and its data never read, as on a server without one.
  const canManagePayments = canManageBilling(auth);
  const provider = canManagePayments ? deps.payments : undefined;
  const now = deps.clock.now();
  // One snapshot: the balance and the grants it is the sum of are read at the same instant.
  const ledger = await deps.db.transaction(
    async (tx) => ({
      balance: await readCreditBalance(tx, auth),
      grants: await listCreditGrants(tx, auth, { spendableAt: now }),
      planGrantIds: await selectPlanGrantIds(tx, auth),
    }),
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
  const [plan, stored, customer, covers, openTopUp] = await Promise.all([
    findWorkspacePlan(deps, auth),
    findStoredTotals(deps, auth),
    provider === undefined ? null : findBillingCustomer(deps.db, auth, "stripe"),
    coversNewRun(deps, auth),
    provider === undefined ? null : findOpenAutoTopUpCharge(deps.db, auth),
  ]);
  // ADR-0152: whether the Owner subscribes or switches is the provider's subscription, never the local plan: a customer
  // is kept from a checkout left halfway, and the operator may set a paid plan without one. Outside any transaction.
  const subscription =
    provider === undefined || customer === null ? null : await provider.findLiveSubscription(customer);
  // The workspace of a session exists: its row is never deleted (ADR-0024).
  if (plan === null) return err({ code: "not_found" });
  const terms = PLAN_CATALOG[plan.plan];
  const pool = cyclePoolOf(ledger.grants, ledger.planGrantIds, plan.cycleEndsAt);
  return ok({
    plan: plan.plan,
    status: plan.status,
    cycleStartedAt: plan.cycleStartedAt,
    cycleEndsAt: plan.cycleEndsAt,
    pastDueSince: plan.pastDueSince,
    credits: {
      availableMillicredits: ledger.balance?.availableMillicredits ?? 0,
      reservedMillicredits: ledger.balance?.reservedMillicredits ?? 0,
      cycleGrantedMillicredits: pool.grantedMillicredits,
      cycleUsedMillicredits: pool.usedMillicredits,
      coversNewRun: covers,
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
    canManagePayments,
    payments:
      provider === undefined
        ? null
        : {
            customer: customer !== null,
            subscribedPlan: subscription?.plan ?? null,
            autoTopUpHeld: openTopUp?.status === "abandoned",
            plans: PAID_PLANS.map((paid) => {
              const { monthlyPriceUsdCents, cycleGrant } = PLAN_CATALOG[paid];
              // The paid plans of the catalog all have a price and a cycle grant (plan-catalog.unit.test.ts).
              if (monthlyPriceUsdCents === null || cycleGrant === null) throw new Error(`${paid} is not sold`);
              return { plan: paid, monthlyPriceUsdCents, credits: cycleGrant.credits };
            }),
          },
  });
}
