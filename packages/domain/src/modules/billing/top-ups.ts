import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext, WorkspaceScope } from "../../platform/auth-context.ts";
import { errorFields } from "../../platform/logger.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import type { PaymentProvider } from "../../ports/payment-provider.ts";
import { holdWorkspaceRow } from "../identity/index.ts";
import { canManageBilling } from "../policy/index.ts";
import {
  type AutoTopUpChargeRow,
  type AutoTopUpRow,
  dangerouslyListWorkspacesToTopUp,
  findBillingCustomer,
  findPendingAutoTopUpCharge,
  insertAutoTopUpCharge,
  listAutoTopUpCharges,
  lockAutoTopUp,
  lockAutoTopUpCharge,
  pauseAutoTopUp,
  readAutoTopUp,
  readCreditBalance,
  readWorkspacePlan,
  settleAutoTopUpChargePaid,
  settleAutoTopUpChargeUnpaid,
  startAutoTopUpAttempt,
  turnOffAutoTopUp,
  upsertAutoTopUp,
} from "./billing.repo.ts";
import { type CreditEntryCounts, grantCredits } from "./credit-ledger.ts";
import { PAYMENT_PROVIDER, PROVIDER_ACTOR, workspaceCustomer } from "./payment-customer.ts";
import { AUTO_TOP_UP_MAX_CREDITS, TOP_UP_PACKS, topUpExpiry, topUpPriceUsdCents } from "./plan-catalog.ts";

// ADR-0161: top-ups. A pack is bought at the provider's checkout and granted by its paid invoice; the automatic top-up
// charges the saved card when the balance falls below the Owner's threshold, at most once at a time and never beyond
// the monthly limit, and grants only what was paid.

/**
 * A charge whose last try the provider has not answered for this long is asked again, with the same keys: it is the
 * same charge.
 */
const REDRIVE_AFTER_MS = 5 * 60_000;
/**
 * Past this, the provider no longer knows the charge's idempotency keys (it keeps them 24 hours): the charge is given
 * up as `abandoned` instead of being asked again, which could charge twice. Nobody knows whether it was paid, so it
 * keeps counting toward the monthly limit; if it was paid, its paid invoice's webhook grants it and settles it as paid.
 */
const ABANDON_AFTER_MS = 23 * 60 * 60_000;

const isPack = (credits: number) => TOP_UP_PACKS.some((pack) => pack === credits);

/** The calendar month (UTC) a charge at `at` counts in. */
const periodOf = (at: Date) => at.toISOString().slice(0, 7);

/** What the plan of the workspace sells a pack of `credits` for; `null` when it sells none. */
async function packPrice(deps: Pick<Deps, "db">, scope: WorkspaceScope, credits: number) {
  const plan = await readWorkspacePlan(deps.db, scope);
  return topUpPriceUsdCents(plan?.plan ?? "internal", credits);
}

type TopUpUnavailable = { code: "not_found" } | { code: "invalid_top_up" } | { code: "top_up_unavailable" };

/**
 * ADR-0161: an Owner buys one top-up pack at the provider's hosted checkout. The workspace's plan must sell extra
 * credits (Starter, Growth, Scale); the credits arrive with the paid invoice's webhook, never with the browser.
 */
export async function startTopUpCheckout(
  deps: Pick<Deps, "db" | "clock" | "payments">,
  auth: AuthContext,
  input: { credits: number; successUrl: string; cancelUrl: string },
): Promise<Result<{ url: string }, TopUpUnavailable>> {
  const payments = deps.payments;
  if (payments === undefined || !canManageBilling(auth)) return err({ code: "not_found" });
  if (!isPack(input.credits)) return err({ code: "invalid_top_up" });
  const amountUsdCents = await packPrice(deps, auth, input.credits);
  if (amountUsdCents === null) return err({ code: "top_up_unavailable" });
  const customerId = await workspaceCustomer(deps, payments, auth);
  return ok(
    await payments.startTopUpCheckout({
      customerId,
      workspaceRef: toPublicId("workspace", auth.workspaceId),
      credits: input.credits,
      amountUsdCents,
      successUrl: input.successUrl,
      cancelUrl: input.cancelUrl,
    }),
  );
}

export type AutoTopUpView = AutoTopUpRow & { chargedThisMonthCredits: number };

/** ADR-0161: the workspace's automatic top-up and what it charged this month; `null` when the Owner set none. */
export async function findAutoTopUp(
  deps: Pick<Deps, "db" | "clock" | "payments">,
  auth: AuthContext,
): Promise<Result<AutoTopUpView | null, { code: "not_found" }>> {
  if (deps.payments === undefined || !canManageBilling(auth)) return err({ code: "not_found" });
  const rule = await readAutoTopUp(deps.db, auth);
  if (rule === null) return ok(null);
  const charges = await listAutoTopUpCharges(deps.db, auth, periodOf(deps.clock.now()));
  return ok({ ...rule, chargedThisMonthCredits: countedCredits(charges) });
}

/**
 * What counts toward the monthly limit: the paid charges, the one not answered yet and the abandoned ones, which may
 * have been paid; only a failed one is known to have charged nothing.
 */
const countedCredits = (charges: AutoTopUpChargeRow[]) =>
  charges.filter((charge) => charge.status !== "failed").reduce((sum, charge) => sum + charge.credits, 0);

/**
 * ADR-0161: an Owner sets the automatic top-up, or saves it again to resume one a failed charge paused. The pack is one
 * of the plan's packs, and the monthly limit holds at least one. The workspace needs the provider's customer (a plan
 * bought at a checkout), whose saved card is charged.
 */
export async function setAutoTopUp(
  deps: Pick<Deps, "db" | "clock" | "payments">,
  auth: AuthContext,
  input: { thresholdCredits: number; packCredits: number; monthlyLimitCredits: number },
): Promise<Result<AutoTopUpView, TopUpUnavailable | { code: "subscription_required" }>> {
  if (deps.payments === undefined || !canManageBilling(auth)) return err({ code: "not_found" });
  const within = (credits: number) => Number.isInteger(credits) && credits > 0 && credits <= AUTO_TOP_UP_MAX_CREDITS;
  if (
    !isPack(input.packCredits) ||
    !within(input.thresholdCredits) ||
    !within(input.monthlyLimitCredits) ||
    input.monthlyLimitCredits < input.packCredits
  ) {
    return err({ code: "invalid_top_up" });
  }
  if ((await packPrice(deps, auth, input.packCredits)) === null) return err({ code: "top_up_unavailable" });
  if ((await findBillingCustomer(deps.db, auth, PAYMENT_PROVIDER)) === null) {
    return err({ code: "subscription_required" });
  }
  await upsertAutoTopUp(deps.db, auth, input, toPublicId("user", auth.userId), deps.clock.now());
  const saved = await findAutoTopUp(deps, auth);
  if (!saved.ok || saved.value === null) throw new Error("the automatic top-up just saved was not found");
  return ok(saved.value);
}

/** ADR-0161: an Owner turns the automatic top-up off; the charges already made stay. */
export async function removeAutoTopUp(
  deps: Pick<Deps, "db" | "clock" | "payments">,
  auth: AuthContext,
): Promise<Result<null, { code: "not_found" }>> {
  if (deps.payments === undefined || !canManageBilling(auth)) return err({ code: "not_found" });
  await turnOffAutoTopUp(deps.db, auth, toPublicId("user", auth.userId), deps.clock.now());
  return ok(null);
}

/**
 * ADR-0161: grants a paid top-up invoice's credits, once by the invoice: the charge's answer and the provider's two
 * webhooks of the same invoice grant one time. An automatic top-up's charge (`charge`) is settled as paid with it.
 */
export async function grantPaidTopUp(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  scope: WorkspaceScope,
  paid: { invoiceId: string; credits: number; charge: { period: string; sequence: number } | null },
) {
  const now = deps.clock.now();
  const granted = await grantCredits(deps, scope, {
    kind: "top_up",
    amountMillicredits: paid.credits * 1000,
    expiresAt: topUpExpiry(now),
    source: paid.invoiceId,
    idempotencyKey: `top_up:${paid.invoiceId}`,
    actor: PROVIDER_ACTOR,
  });
  // The workspace is never deleted and the pack is far below the ledger's limits: a refusal is a bug.
  if (!granted.ok) throw new Error(`granting a top-up failed: ${granted.error.code}`);
  if (paid.charge !== null) {
    await settleAutoTopUpChargePaid(deps.db, scope, paid.charge, paid.invoiceId, now);
  }
  return granted.value;
}

/** The charge's provider key and reference: the workspace, the month and the sequence identify it. */
const chargeRef = (charge: Pick<AutoTopUpChargeRow, "period" | "sequence">) => `${charge.period}:${charge.sequence}`;

/** Reads `period:sequence` back from an invoice's reference; `null` when it is not one. */
export function parseChargeRef(ref: string): { period: string; sequence: number } | null {
  const match = /^(\d{4}-\d{2}):([1-9]\d{0,5})$/.exec(ref);
  return match?.[1] && match[2] ? { period: match[1], sequence: Number(match[2]) } : null;
}

/**
 * ADR-0161, the rule of the limit: the ONLY two ways a charge leaves the monthly limit (`failed`). (1) `declined`:
 * Stripe voided its invoice, the same for every try of the charge, so it can never be paid. (2) `no_payment_method` on
 * the first try while no other try started (`attemptsStarted` read under the lock): only the card was looked up, no
 * call of the charge was made. Anything else whose fate is unknown stays counted, as abandoned. A third way is a change
 * of the ADR, and `top-ups.unit.test.ts` fails on it.
 */
export function freesMonthlyLimit(tried: {
  outcome: "declined" | "no_payment_method";
  attempt: number;
  attemptsStarted: number | null;
}): boolean {
  if (tried.outcome === "declined") return true;
  return tried.attempt === 1 && tried.attemptsStarted === 1;
}

type TopUpOutcome =
  | "off"
  | "above_threshold"
  | "in_flight"
  | "monthly_limit"
  | "unavailable"
  | "abandoned"
  | "charged"
  | "declined";

/**
 * ADR-0161: the automatic top-up of one workspace. Under the lock of its rule: with a charge not answered yet, it waits
 * (or asks it again, with the same keys, once it is old); otherwise, below the threshold and within the month's limit,
 * it writes the charge before the provider is asked, so two triggers at once charge once. After the commit, the
 * provider charges the saved card: paid, the invoice's credits are granted; declined or without a card, nothing is
 * granted and the rule pauses until the Owner saves it again.
 */
export async function topUpIfLow(
  deps: Pick<Deps, "db" | "clock" | "logger"> & { payments: Pick<PaymentProvider, "chargeTopUp"> },
  scope: WorkspaceScope,
): Promise<{ outcome: TopUpOutcome; entries: CreditEntryCounts }> {
  const now = deps.clock.now();
  const decided = await deps.db.transaction(async (tx) => {
    if (!(await holdWorkspaceRow(tx, scope))) return { outcome: "off" as const };
    const rule = await lockAutoTopUp(tx, scope);
    if (rule === null || rule.pausedReason !== null) return { outcome: "off" as const };
    const customerId = await findBillingCustomer(tx, scope, PAYMENT_PROVIDER);
    const pending = await findPendingAutoTopUpCharge(tx, scope);
    if (pending !== null) {
      if (now.getTime() - pending.attemptedAt.getTime() < REDRIVE_AFTER_MS) return { outcome: "in_flight" as const };
      if (now.getTime() - pending.createdAt.getTime() >= ABANDON_AFTER_MS || customerId === null) {
        await settleAutoTopUpChargeUnpaid(tx, scope, pending, { final: false, invoiceId: null }, now);
        return { outcome: "abandoned" as const };
      }
      const attempt = await startAutoTopUpAttempt(tx, scope, pending, now);
      return { outcome: "charge" as const, charge: pending, customerId, attempt };
    }
    const balance = await readCreditBalance(tx, scope);
    if ((balance?.availableMillicredits ?? 0) >= rule.thresholdCredits * 1000) {
      return { outcome: "above_threshold" as const };
    }
    const plan = await readWorkspacePlan(tx, scope);
    const amountUsdCents = topUpPriceUsdCents(plan?.plan ?? "internal", rule.packCredits);
    if (amountUsdCents === null || customerId === null) return { outcome: "unavailable" as const };
    const period = periodOf(now);
    const charges = await listAutoTopUpCharges(tx, scope, period);
    if (countedCredits(charges) + rule.packCredits > rule.monthlyLimitCredits) {
      return { outcome: "monthly_limit" as const };
    }
    const charge = await insertAutoTopUpCharge(
      tx,
      scope,
      { period, sequence: charges.length + 1, credits: rule.packCredits, amountUsdCents },
      now,
    );
    return { outcome: "charge" as const, charge, customerId, attempt: 1 };
  });
  if (decided.outcome !== "charge") return { outcome: decided.outcome, entries: {} };

  const { charge, customerId, attempt } = decided;
  const workspaceRef = toPublicId("workspace", scope.workspaceId);
  const charged = await deps.payments.chargeTopUp({
    customerId,
    workspaceRef,
    chargeId: chargeRef(charge),
    credits: charge.credits,
    amountUsdCents: charge.amountUsdCents,
    idempotencyKey: `auto_top_up:${workspaceRef}:${chargeRef(charge)}`,
  });
  // ADR-0014: ids, the charge's reference and amounts; nothing of the customer.
  const fields = { workspaceId: workspaceRef, charge: chargeRef(charge), credits: charge.credits };
  if (charged.outcome === "paid") {
    const granted = await grantPaidTopUp(deps, scope, {
      invoiceId: charged.invoiceId,
      credits: charge.credits,
      charge,
    });
    deps.logger.info("automatic top-up charged", { ...fields, invoiceId: charged.invoiceId });
    return { outcome: "charged", entries: granted.entries };
  }
  const reason = charged.outcome === "declined" ? "payment_failed" : "no_payment_method";
  // ADR-0161, the rule of the limit: a charge leaves it (`failed`) only on the provider's final word that it charges
  // nothing. A decline is one: its invoice, the same for every try of the charge, was voided. No card is one only for
  // the first try while no other try started: it was found before any call of the charge. A retry, or a first try that
  // another overtook, may follow a try that was paid: it stays counted, as abandoned, until its paid invoice settles it.
  await deps.db.transaction(async (tx) => {
    // The same order of locks as the decision above: the workspace, the rule, then the charge.
    await holdWorkspaceRow(tx, scope);
    await lockAutoTopUp(tx, scope);
    const row = await lockAutoTopUpCharge(tx, scope, charge);
    const final = freesMonthlyLimit({ outcome: charged.outcome, attempt, attemptsStarted: row?.attempts ?? null });
    const invoiceId = charged.outcome === "declined" ? charged.invoiceId : null;
    await settleAutoTopUpChargeUnpaid(tx, scope, charge, { final, invoiceId }, now);
    await pauseAutoTopUp(tx, scope, reason, now);
  });
  deps.logger.warn("automatic top-up not charged", { ...fields, reason });
  return { outcome: "declined", entries: {} };
}

/**
 * ADR-0161: the sweep of the automatic top-ups: each workspace below its threshold, or with a charge not answered, is
 * tried once. One workspace failing (the provider down) does not stop the others; its charge is asked again later.
 */
export async function topUpLowBalances(
  deps: Pick<Deps, "db" | "clock" | "logger"> & { payments: Pick<PaymentProvider, "chargeTopUp"> },
): Promise<{ entries: CreditEntryCounts[] }> {
  const entries: CreditEntryCounts[] = [];
  for (const workspaceId of await dangerouslyListWorkspacesToTopUp(deps.db)) {
    try {
      entries.push((await topUpIfLow(deps, { workspaceId })).entries);
    } catch (error) {
      deps.logger.error("automatic top-up failed", {
        workspaceId: toPublicId("workspace", workspaceId),
        ...errorFields(error),
      });
    }
  }
  return { entries };
}
