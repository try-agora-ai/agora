import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import type { PaidPlan, PaymentEvent, PaymentInvoice } from "../../ports/payment-provider.ts";
import { canManageBilling } from "../policy/index.ts";
import { dangerouslyFindWorkspaceOfCustomer, findBillingCustomer } from "./billing.repo.ts";
import { type CheckoutDestination, type CheckoutReturnUrls, issueCheckoutReturn } from "./checkout-return.ts";
import type { CreditEntryCounts } from "./credit-ledger.ts";
import { PAYMENT_PROVIDER as PROVIDER, PROVIDER_ACTOR, workspaceCustomer } from "./payment-customer.ts";
import { PLAN_CATALOG, TOP_UP_PACKS } from "./plan-catalog.ts";
import type { PlanFact } from "./plan-transitions.ts";
import { grantPaidTopUp, parseChargeRef } from "./top-ups.ts";
import { applyPlanFact, type PlanStatusChange } from "./workspace-plan.ts";

// ADR-0150: the payment provider charges and our ledger keeps the balance (ADR-0146). A workspace gets the provider's
// customer at its first checkout; a paid invoice reaches the workspace through that link, puts it on the plan and
// grants the cycle's credits once.

/**
 * Opens the provider's hosted checkout of a paid plan for the workspace, creating its customer the first time. Only
 * an Owner; anyone else, or a server without a payment provider, finds nothing. #1412 (ADR-0172): the browser comes
 * back to `returnTo`, by a reference bound to this workspace, person and session (`issueCheckoutReturn`).
 */
export async function startPlanCheckout(
  deps: Pick<Deps, "db" | "clock" | "payments" | "redis">,
  auth: AuthContext,
  input: { plan: PaidPlan; returnTo: CheckoutDestination; returnUrls: CheckoutReturnUrls; sessionId: string },
): Promise<Result<{ url: string }, { code: "not_found" }>> {
  const payments = deps.payments;
  if (payments === undefined || !canManageBilling(auth)) return err({ code: "not_found" });
  const customerId = await workspaceCustomer(deps, payments, auth);
  const workspaceRef = toPublicId("workspace", auth.workspaceId);
  const urls = input.returnUrls(
    await issueCheckoutReturn(deps, auth, { sessionId: input.sessionId, to: input.returnTo }),
  );
  return ok(await payments.startCheckout({ customerId, workspaceRef, plan: input.plan, ...urls }));
}

/** What became of a webhook's event; the counter of the webhooks counts by it. */
type PaymentEventResult =
  | "applied"
  | "duplicate"
  | "ignored"
  | "no_invoice"
  | "unknown_invoice"
  | "not_paid"
  | "already_paid"
  | "not_a_cycle"
  | "unknown_price"
  | "unknown_customer"
  | "unknown_subscription"
  | "not_ended"
  | "too_early";

export type ReceivedPaymentEvent = {
  result: PaymentEventResult;
  entries: CreditEntryCounts;
  /** The plan's status change, for the counter of plan transitions (ADR-0152). */
  statusChange: PlanStatusChange | null;
};

/**
 * Acts on a verified event of the provider, always on what it reads again from the provider, never on what the event
 * carried: a completed checkout or a paid invoice applies the invoice when it is paid; a failed payment puts the plan
 * past due when the invoice is still unpaid; an ended subscription cancels the plan (ADR-0150, ADR-0152). Each acts on
 * the workspace of that customer only, through `applyPlanFact`. Any other event is ignored with a log line. A plan
 * change of a cycle the workspace has not opened is `too_early`, for the provider to tell it again.
 */
export async function receivePaymentEvent(
  deps: Pick<Deps, "db" | "clock" | "logger" | "payments">,
  event: PaymentEvent,
): Promise<ReceivedPaymentEvent> {
  const payments = deps.payments;
  const nothing = (result: PaymentEventResult, fields: Record<string, string> = {}) => {
    // ADR-0014: the provider's ids and the event's name only, never the customer's data.
    deps.logger.info("payment event not applied", { eventId: event.eventId, result, ...fields });
    return { result, entries: {}, statusChange: null };
  };
  if (payments === undefined) throw new Error("a payment event arrived on a server without a payment provider");
  const workspaceOf = (customerId: string) =>
    dangerouslyFindWorkspaceOfCustomer(deps.db, { provider: PROVIDER, customerId });

  switch (event.kind) {
    case "ignored":
      return nothing("ignored", { type: event.type });
    case "subscription_ended": {
      const subscription = await payments.findSubscription(event.subscriptionId);
      const ids = { subscriptionId: event.subscriptionId };
      if (subscription === null) return nothing("unknown_subscription", ids);
      if (subscription.endedAt === null) return nothing("not_ended", ids);
      const workspaceId = await workspaceOf(subscription.customerId);
      if (workspaceId === null) return nothing("unknown_customer", ids);
      return applied(deps, workspaceId, { kind: "subscription_ended", endedAt: subscription.endedAt }, ids);
    }
    case "checkout_completed":
    case "invoice_paid":
    case "payment_failed": {
      if (event.invoiceId === null) return nothing("no_invoice");
      const invoice = await payments.findInvoice(event.invoiceId);
      if (invoice === null) return nothing("unknown_invoice", { invoiceId: event.invoiceId });
      const ids = { invoiceId: invoice.invoiceId };
      if (event.kind === "payment_failed") {
        // Paid since the failure, the paid invoice's own event applies it; a failed proration changes nothing, as the
        // plan changes only once it is paid.
        if (invoice.paid) return nothing("already_paid", ids);
        if (invoice.reason !== "cycle") return nothing("not_a_cycle", ids);
      } else if (!invoice.paid) {
        return nothing("not_paid", ids);
      }
      if (invoice.reason === "top_up") {
        const workspaceId = await workspaceOf(invoice.customerId);
        if (workspaceId === null) return nothing("unknown_customer", ids);
        return topUpApplied(deps, workspaceId, invoice, nothing);
      }
      if (invoice.plan === null) return nothing("unknown_price", ids);
      const workspaceId = await workspaceOf(invoice.customerId);
      if (workspaceId === null) return nothing("unknown_customer", ids);
      const fact: PlanFactWithoutTime =
        event.kind === "payment_failed"
          ? { kind: "payment_failed", periodStart: invoice.periodStart }
          : invoice.reason === "plan_change"
            ? {
                kind: "plan_change_paid",
                plan: invoice.plan,
                fromPlan: invoice.fromPlan,
                changedAt: invoice.periodStart,
                invoiceId: invoice.invoiceId,
              }
            : {
                kind: "cycle_paid",
                plan: invoice.plan,
                periodStart: invoice.periodStart,
                periodEnd: invoice.periodEnd,
                invoiceId: invoice.invoiceId,
              };
      return applied(deps, workspaceId, fact, { ...ids, plan: invoice.plan });
    }
    default:
      return assertNever(event);
  }
}

/**
 * ADR-0161: a paid top-up invoice grants its pack's credits once, by the invoice, and settles the automatic top-up's
 * charge it paid. An invoice naming no pack of ours grants nothing.
 */
async function topUpApplied(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  workspaceId: string,
  invoice: PaymentInvoice,
  nothing: (result: PaymentEventResult, fields?: Record<string, string>) => ReceivedPaymentEvent,
): Promise<ReceivedPaymentEvent> {
  const ids = { invoiceId: invoice.invoiceId };
  const credits = invoice.topUpCredits;
  if (credits === undefined || !TOP_UP_PACKS.some((pack) => pack === credits)) return nothing("unknown_price", ids);
  const charge = invoice.topUpChargeId === undefined ? null : parseChargeRef(invoice.topUpChargeId);
  const { entries } = await grantPaidTopUp(
    deps,
    { workspaceId },
    { invoiceId: invoice.invoiceId, credits, charge, settledBy: PROVIDER_ACTOR },
  );
  if (!entries.grant) return { result: "duplicate", entries, statusChange: null };
  deps.logger.info("payment event applied", {
    workspaceId: toPublicId("workspace", workspaceId),
    fact: "top_up_paid",
    ...ids,
    grantedMillicredits: credits * 1000,
  });
  return { result: "applied", entries, statusChange: null };
}

type PlanFactWithoutTime = DistributiveOmit<PlanFact, "at">;
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

async function applied(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  workspaceId: string,
  fact: PlanFactWithoutTime,
  fields: Record<string, string>,
): Promise<ReceivedPaymentEvent> {
  const result = await applyPlanFact(
    deps,
    { workspaceId },
    { ...fact, at: deps.clock.now() },
    { actor: PROVIDER_ACTOR, source: PROVIDER },
  );
  // The workspace was linked to the customer and is never deleted; a ledger refusal here is a bug, retried by the
  // provider once fixed.
  if (!result.ok) throw new Error(`applying a payment event failed: ${result.error.code}`);
  const { changed, tooEarly, statusChange, grantedMillicredits, entries } = result.value;
  const workspace = toPublicId("workspace", workspaceId);
  if (tooEarly) {
    deps.logger.info("payment event not applied", { workspaceId: workspace, result: "too_early", ...fields });
    return { result: "too_early", entries, statusChange };
  }
  if (!changed && grantedMillicredits === 0) return { result: "duplicate", entries, statusChange };
  deps.logger.info("payment event applied", {
    workspaceId: workspace,
    fact: fact.kind,
    ...fields,
    planChanged: changed,
    grantedMillicredits,
  });
  return { result: "applied", entries, statusChange };
}

function assertNever(value: never): never {
  throw new Error(`unhandled payment event: ${JSON.stringify(value)}`);
}

/**
 * ADR-0152: a session of the provider's portal for the workspace's customer, coming back to `returnUrl`. Only an
 * Owner; anyone else, or a server without a payment provider, finds nothing. A workspace that never checked out has no
 * customer to manage.
 */
export async function openBillingPortal(
  deps: Pick<Deps, "db" | "payments">,
  auth: AuthContext,
  input: { returnUrl: string },
): Promise<Result<{ url: string }, { code: "not_found" } | { code: "subscription_required" }>> {
  const payments = deps.payments;
  if (payments === undefined || !canManageBilling(auth)) return err({ code: "not_found" });
  const customerId = await findBillingCustomer(deps.db, auth, PROVIDER);
  if (customerId === null) return err({ code: "subscription_required" });
  return ok(await payments.openPortal({ customerId, returnUrl: input.returnUrl }));
}

/**
 * ADR-0152: an Owner moves the workspace's subscription to another paid plan. A larger plan (by its monthly price)
 * changes now, once the proration is paid, which the provider's invoice then applies here with the credits of what is
 * left of the cycle; a smaller one changes at the end of the cycle, with the renewal. Only an Owner; the others find
 * nothing. Whether the change waits is decided by the subscription's plan at the provider, not the workspace's, so a
 * smaller plan already asked for counts.
 */
export async function changeWorkspacePlan(
  deps: Pick<Deps, "db" | "clock" | "payments">,
  auth: AuthContext,
  input: { plan: PaidPlan },
): Promise<
  Result<{ when: "now" | "period_end" | "unchanged" }, { code: "not_found" } | { code: "subscription_required" }>
> {
  const payments = deps.payments;
  if (payments === undefined || !canManageBilling(auth)) return err({ code: "not_found" });
  const customerId = await findBillingCustomer(deps.db, auth, PROVIDER);
  if (customerId === null) return err({ code: "subscription_required" });
  const subscription = await payments.findLiveSubscription(customerId);
  if (subscription === null || subscription.plan === null) return err({ code: "subscription_required" });
  const from = subscription.plan;
  if (from === input.plan) return ok({ when: "unchanged" });
  const when = priceOf(input.plan) > priceOf(from) ? "now" : "period_end";
  // The same change asked twice within the minute (a double click) is one change at the provider; asked again later,
  // after a change back, it is a change of its own.
  const minute = deps.clock.now().toISOString().slice(0, 16);
  await payments.changeSubscriptionPlan({
    subscriptionId: subscription.subscriptionId,
    plan: input.plan,
    when,
    idempotencyKey: `plan_change:${subscription.subscriptionId}:${from}:${input.plan}:${minute}`,
  });
  return ok({ when });
}

const priceOf = (plan: PaidPlan) => PLAN_CATALOG[plan].monthlyPriceUsdCents ?? 0;
