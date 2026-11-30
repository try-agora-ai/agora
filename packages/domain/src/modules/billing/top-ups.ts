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
  countAutoTopUpCharges,
  dangerouslyListWorkspacesToTopUp,
  findBillingCustomer,
  findOpenAutoTopUpCharge,
  insertAutoTopUpCharge,
  lockAutoTopUp,
  lockAutoTopUpCharge,
  pauseAutoTopUp,
  readAutoTopUp,
  readCreditBalance,
  readWorkspacePlan,
  settleAutoTopUpChargePaid,
  settleAutoTopUpChargeUnpaid,
  startAutoTopUpAttempt,
  sumPaidAutoTopUpCredits,
  turnOffAutoTopUp,
  upsertAutoTopUp,
} from "./billing.repo.ts";
import { type CheckoutReturnUrls, issueCheckoutReturn } from "./checkout-return.ts";
import { type CreditEntryCounts, grantCredits } from "./credit-ledger.ts";
import { PAYMENT_PROVIDER, PROVIDER_ACTOR, workspaceCustomer } from "./payment-customer.ts";
import { AUTO_TOP_UP_MAX_CREDITS, TOP_UP_PACKS, topUpExpiry, topUpPriceUsdCents } from "./plan-catalog.ts";

// ADR-0161: top-ups. A pack is bought at the provider's checkout and granted by its paid invoice. The automatic top-up
// charges the saved card when the balance falls below the Owner's threshold, under two rules that keep it within the
// monthly limit by construction: (1) one open charge per workspace: no new charge while one is unsettled; (2) a paid
// charge counts toward the limit of the month it is settled in, and an open one toward the current month.

/**
 * A charge whose last try the provider has not answered for this long is asked again, with the same keys: it is the
 * same charge.
 */
const REDRIVE_AFTER_MS = 5 * 60_000;
/**
 * Past this, the provider no longer knows the charge's idempotency keys (it keeps them 24 hours): the charge is given
 * up as `abandoned` instead of being asked again, which could charge twice. It stays open, so the automatic top-up of
 * the workspace stops until its paid invoice, or the operator asking the provider (`ops:top-up settle`), settles it.
 */
const ABANDON_AFTER_MS = 23 * 60 * 60_000;
/**
 * ADR-0161: a try of a charge creates and pays its invoice only within this of its start; past it, it stops. Well under
 * the hour the operator waits before settling a charge with no invoice, so no try older than that creates or pays one.
 */
const TRY_DEADLINE_MS = 10 * 60_000;
/** The operator settles a charge with no invoice at the provider only after this, as the provider's search lags. */
const SETTLE_WITHOUT_INVOICE_AFTER_MS = 60 * 60_000;

const isPack = (credits: number) => TOP_UP_PACKS.some((pack) => pack === credits);

/** The calendar month (UTC) of `at`, as `YYYY-MM`: part of a charge's reference. */
const periodOf = (at: Date) => at.toISOString().slice(0, 7);

/** The calendar month (UTC) of `at`, as the bounds a paid charge's settlement falls within. */
function monthOf(at: Date): { from: Date; to: Date } {
  const from = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));
  return { from, to: new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1)) };
}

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
  deps: Pick<Deps, "db" | "clock" | "payments" | "redis">,
  auth: AuthContext,
  input: { credits: number; returnUrls: CheckoutReturnUrls; sessionId: string },
): Promise<Result<{ url: string }, TopUpUnavailable>> {
  const payments = deps.payments;
  if (payments === undefined || !canManageBilling(auth)) return err({ code: "not_found" });
  if (!isPack(input.credits)) return err({ code: "invalid_top_up" });
  const amountUsdCents = await packPrice(deps, auth, input.credits);
  if (amountUsdCents === null) return err({ code: "top_up_unavailable" });
  const customerId = await workspaceCustomer(deps, payments, auth);
  // #1412 (ADR-0172): a top-up is bought in Billing, and comes back there.
  const urls = input.returnUrls(await issueCheckoutReturn(deps, auth, { sessionId: input.sessionId, to: "billing" }));
  return ok(
    await payments.startTopUpCheckout({
      customerId,
      workspaceRef: toPublicId("workspace", auth.workspaceId),
      credits: input.credits,
      amountUsdCents,
      ...urls,
    }),
  );
}

export type AutoTopUpView = Omit<AutoTopUpRow, "pausedReason"> & {
  /** `charge_unsettled` while an abandoned charge holds the automatic top-up until it is settled. */
  pausedReason: AutoTopUpRow["pausedReason"] | "charge_unsettled";
  chargedThisMonthCredits: number;
};

/**
 * ADR-0161: the workspace's automatic top-up and what it charged this month (the charges settled as paid in it, and the
 * open one); `null` when the Owner set none.
 */
export async function findAutoTopUp(
  deps: Pick<Deps, "db" | "clock" | "payments">,
  auth: AuthContext,
): Promise<Result<AutoTopUpView | null, { code: "not_found" }>> {
  if (deps.payments === undefined || !canManageBilling(auth)) return err({ code: "not_found" });
  const rule = await readAutoTopUp(deps.db, auth);
  if (rule === null) return ok(null);
  const open = await findOpenAutoTopUpCharge(deps.db, auth);
  const paid = await sumPaidAutoTopUpCredits(deps.db, auth, monthOf(deps.clock.now()));
  return ok({
    ...rule,
    pausedReason: open?.status === "abandoned" ? "charge_unsettled" : rule.pausedReason,
    chargedThisMonthCredits: paid + (open?.credits ?? 0),
  });
}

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
  paid: {
    invoiceId: string;
    credits: number;
    charge: { period: string; sequence: number } | null;
    /** Who settles the charge: `system` on the charge's own answer, the provider by its webhook, or the operator. */
    settledBy: string;
  },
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
    await settleAutoTopUpChargePaid(deps.db, scope, paid.charge, paid.invoiceId, paid.settledBy, now);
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

/** What says an open charge charged nothing, and how sure it is. */
type UnchargedEvidence =
  /**
   * The provider confirmed its invoice can never be paid: voided (the same invoice for every try of the charge), or a
   * draft deleted.
   */
  | { kind: "unpayable_at_provider" }
  /** A try found no card before any call of the charge; `attemptsStarted` is read under the lock. */
  | { kind: "no_card"; attempt: number; attemptsStarted: number | null }
  /**
   * The provider's search found no invoice for the charge, `lastTryAgeMs` after its last try, and the operator
   * `confirmed` in the provider's dashboard that there is none.
   */
  | { kind: "no_invoice_at_provider"; lastTryAgeMs: number; confirmed: boolean };

/**
 * ADR-0161: the ONLY two ways an open charge is settled as charging nothing (`failed`). (1) The provider confirmed its
 * invoice can never be paid (void, or a draft deleted). (2) Proof that nothing was asked of it: the only try that
 * started found no card before any call of the charge; or, an hour after its last try (past every try's deadline, so
 * none can still create or pay an invoice), the provider has no invoice for it and the operator confirmed so in the
 * provider's dashboard. Anything else stays open, as abandoned. A third way is a change of the ADR, and
 * `top-ups.unit.test.ts` fails on it.
 */
export function settlesAsUncharged(evidence: UnchargedEvidence): boolean {
  switch (evidence.kind) {
    case "unpayable_at_provider":
      return true;
    case "no_card":
      return evidence.attempt === 1 && evidence.attemptsStarted === 1;
    case "no_invoice_at_provider":
      return evidence.confirmed && evidence.lastTryAgeMs >= SETTLE_WITHOUT_INVOICE_AFTER_MS;
    default:
      return assertNever(evidence);
  }
}

function assertNever(value: never): never {
  throw new Error(`unhandled evidence: ${JSON.stringify(value)}`);
}

type TopUpOutcome =
  | "off"
  | "above_threshold"
  | "in_flight"
  | "unsettled"
  | "monthly_limit"
  | "unavailable"
  | "abandoned"
  | "charged"
  | "declined"
  | "expired";

/**
 * ADR-0161: the automatic top-up of one workspace, under the lock of its rule. With a charge open, no other is made: a
 * pending one is asked again, with the same keys, once its last try is old (or given up as abandoned past a day); an
 * abandoned one holds the automatic top-up until it is settled. Without one, below the threshold and with the month's
 * paid charges plus the pack within the limit, it writes the charge before the provider is asked. After the commit, the
 * provider charges the saved card: paid, the invoice's credits are granted and the charge settled in this month;
 * declined or without a card, nothing is granted and the rule pauses until the Owner saves it again.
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
    const open = await findOpenAutoTopUpCharge(tx, scope);
    if (open?.status === "abandoned") return { outcome: "unsettled" as const };
    if (open !== null) {
      if (now.getTime() - open.attemptedAt.getTime() < REDRIVE_AFTER_MS) return { outcome: "in_flight" as const };
      if (now.getTime() - open.createdAt.getTime() >= ABANDON_AFTER_MS || customerId === null) {
        await settleAutoTopUpChargeUnpaid(tx, scope, open, { final: false, invoiceId: null, settledBy: "system" }, now);
        return { outcome: "abandoned" as const };
      }
      const attempt = await startAutoTopUpAttempt(tx, scope, open, now);
      return { outcome: "charge" as const, charge: open, customerId, attempt };
    }
    const balance = await readCreditBalance(tx, scope);
    if ((balance?.availableMillicredits ?? 0) >= rule.thresholdCredits * 1000) {
      return { outcome: "above_threshold" as const };
    }
    const plan = await readWorkspacePlan(tx, scope);
    const amountUsdCents = topUpPriceUsdCents(plan?.plan ?? "internal", rule.packCredits);
    if (amountUsdCents === null || customerId === null) return { outcome: "unavailable" as const };
    const paidThisMonth = await sumPaidAutoTopUpCredits(tx, scope, monthOf(now));
    if (paidThisMonth + rule.packCredits > rule.monthlyLimitCredits) return { outcome: "monthly_limit" as const };
    const period = periodOf(now);
    const sequence = (await countAutoTopUpCharges(tx, scope, period)) + 1;
    const charge = await insertAutoTopUpCharge(
      tx,
      scope,
      { period, sequence, credits: rule.packCredits, amountUsdCents },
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
    onTime: () => deps.clock.now().getTime() - now.getTime() < TRY_DEADLINE_MS,
  });
  // ADR-0014: ids, the charge's reference and amounts; nothing of the customer.
  const fields = { workspaceId: workspaceRef, charge: chargeRef(charge), credits: charge.credits };
  if (charged.outcome === "expired") {
    // The charge stays as it is: pending, for a later try or the operator.
    deps.logger.warn("automatic top-up try expired", fields);
    return { outcome: "expired", entries: {} };
  }
  if (charged.outcome === "paid") {
    const granted = await grantPaidTopUp(deps, scope, {
      invoiceId: charged.invoiceId,
      credits: charge.credits,
      charge,
      settledBy: "system",
    });
    deps.logger.info("automatic top-up charged", { ...fields, invoiceId: charged.invoiceId });
    return { outcome: "charged", entries: granted.entries };
  }
  const reason = charged.outcome === "declined" ? "payment_failed" : "no_payment_method";
  await deps.db.transaction(async (tx) => {
    // The same order of locks as the decision above: the workspace, the rule, then the charge.
    await holdWorkspaceRow(tx, scope);
    await lockAutoTopUp(tx, scope);
    const row = await lockAutoTopUpCharge(tx, scope, charge);
    const final = settlesAsUncharged(
      charged.outcome === "declined"
        ? { kind: "unpayable_at_provider" }
        : { kind: "no_card", attempt, attemptsStarted: row?.attempts ?? null },
    );
    const invoiceId = charged.outcome === "declined" ? charged.invoiceId : null;
    await settleAutoTopUpChargeUnpaid(tx, scope, charge, { final, invoiceId, settledBy: "system" }, now);
    await pauseAutoTopUp(tx, scope, reason, now);
  });
  deps.logger.warn("automatic top-up not charged", { ...fields, reason });
  return { outcome: "declined", entries: {} };
}

/**
 * ADR-0161: what the operator reads of a workspace's automatic top-up: the rule (`null` when none is on), its open
 * charge, and the credits of the charges settled as paid this month.
 */
export async function inspectAutoTopUp(deps: Pick<Deps, "db" | "clock">, scope: WorkspaceScope) {
  const rule = await readAutoTopUp(deps.db, scope);
  const open = await findOpenAutoTopUpCharge(deps.db, scope);
  const paidThisMonthCredits = await sumPaidAutoTopUpCredits(deps.db, scope, monthOf(deps.clock.now()));
  return {
    rule,
    open: open && {
      charge: chargeRef(open),
      status: open.status,
      credits: open.credits,
      attempts: open.attempts,
      createdAt: open.createdAt,
      attemptedAt: open.attemptedAt,
    },
    paidThisMonthCredits,
  };
}

type SettledByOperator = "paid" | "voided" | "void" | "deleted_draft" | "no_invoice";

/**
 * ADR-0161: the operator settles the workspace's abandoned charge by asking the provider for its invoice: paid, its
 * credits are granted and the charge settled as paid; void, it is settled as charging nothing; open, the command voids
 * it first, and a draft is deleted first, so it can never be paid (a void or a delete that fails leaves the charge
 * open). A charge the provider's search finds no invoice for is settled only an hour after its last try (past every
 * try's deadline) and only with the operator's confirmation, `confirmedNoInvoice`, that the provider's dashboard shows
 * none; without it nothing changes. `by` is recorded as who settled it. A pending charge is still the sweep's.
 */
export async function settleAbandonedTopUp(
  deps: Pick<Deps, "db" | "clock" | "logger"> & {
    payments: Pick<PaymentProvider, "findTopUpInvoice" | "voidTopUpInvoice" | "deleteTopUpDraft">;
  },
  scope: WorkspaceScope,
  operator: { by: string; confirmedNoInvoice: boolean },
): Promise<
  Result<
    { settled: SettledByOperator; charge: string; entries: CreditEntryCounts },
    { code: "no_abandoned_charge" } | { code: "too_recent"; charge: string } | { code: "no_invoice"; charge: string }
  >
> {
  const now = deps.clock.now();
  const open = await findOpenAutoTopUpCharge(deps.db, scope);
  const customerId = await findBillingCustomer(deps.db, scope, PAYMENT_PROVIDER);
  if (open?.status !== "abandoned" || customerId === null) return err({ code: "no_abandoned_charge" });
  const ref = chargeRef(open);
  const invoice = await deps.payments.findTopUpInvoice({ customerId, chargeId: ref });
  if (invoice?.state === "paid") {
    const granted = await grantPaidTopUp(deps, scope, {
      invoiceId: invoice.invoiceId,
      credits: open.credits,
      charge: open,
      settledBy: operator.by,
    });
    return ok({ settled: "paid", charge: ref, entries: granted.entries });
  }
  if (invoice === null) {
    const lastTryAgeMs = now.getTime() - open.attemptedAt.getTime();
    if (lastTryAgeMs < SETTLE_WITHOUT_INVOICE_AFTER_MS) return err({ code: "too_recent", charge: ref });
    if (!operator.confirmedNoInvoice) return err({ code: "no_invoice", charge: ref });
  } else if (invoice.state === "open") {
    const workspaceRef = toPublicId("workspace", scope.workspaceId);
    await deps.payments.voidTopUpInvoice({
      invoiceId: invoice.invoiceId,
      idempotencyKey: `auto_top_up:${workspaceRef}:${ref}:void`,
    });
  } else if (invoice.state === "draft") {
    await deps.payments.deleteTopUpDraft({ invoiceId: invoice.invoiceId });
  }
  // A void or a delete that did not happen threw above: the charge stays open.
  const final = settlesAsUncharged(
    invoice === null
      ? {
          kind: "no_invoice_at_provider",
          lastTryAgeMs: now.getTime() - open.attemptedAt.getTime(),
          confirmed: operator.confirmedNoInvoice,
        }
      : { kind: "unpayable_at_provider" },
  );
  if (!final) throw new Error("an abandoned charge the operator settles was not shown to charge nothing");
  await settleAutoTopUpChargeUnpaid(
    deps.db,
    scope,
    open,
    { final, invoiceId: invoice?.invoiceId ?? null, settledBy: operator.by },
    now,
  );
  const settled =
    invoice === null
      ? "no_invoice"
      : invoice.state === "open"
        ? "voided"
        : invoice.state === "draft"
          ? "deleted_draft"
          : "void";
  return ok({ settled, charge: ref, entries: {} });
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
