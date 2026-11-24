import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import type { PaidPlan, PaymentEvent, PaymentProvider } from "../../ports/payment-provider.ts";
import { canManageBilling } from "../policy/index.ts";
import { dangerouslyFindWorkspaceOfCustomer, findBillingCustomer, insertBillingCustomer } from "./billing.repo.ts";
import type { CreditEntryCounts } from "./credit-ledger.ts";
import { applyPaidInvoice } from "./workspace-plan.ts";

// ADR-0150: the payment provider charges and our ledger keeps the balance (ADR-0146). A workspace gets the provider's
// customer at its first checkout; a paid invoice reaches the workspace through that link, puts it on the plan and
// grants the cycle's credits once.

const PROVIDER = "stripe";
/** Who changed the plan and granted the credits, in the plan's history and the ledger. */
const PROVIDER_ACTOR = `provider:${PROVIDER}`;

/**
 * Opens the provider's hosted checkout of a paid plan for the workspace, creating its customer the first time. Only
 * an Owner; anyone else, or a server without a payment provider, finds nothing.
 */
export async function startPlanCheckout(
  deps: Pick<Deps, "db" | "clock" | "payments">,
  auth: AuthContext,
  input: { plan: PaidPlan; successUrl: string; cancelUrl: string },
): Promise<Result<{ url: string }, { code: "not_found" }>> {
  const payments = deps.payments;
  if (payments === undefined || !canManageBilling(auth)) return err({ code: "not_found" });
  const customerId = await customerOf(deps, payments, auth);
  const workspaceRef = toPublicId("workspace", auth.workspaceId);
  return ok(await payments.startCheckout({ customerId, plan: input.plan, workspaceRef, ...input }));
}

/**
 * The workspace's customer, created at the provider when it has none. The provider's call is outside any transaction;
 * two first checkouts at once send the same idempotency key, get the same customer, and the link is written once.
 */
async function customerOf(deps: Pick<Deps, "db" | "clock">, payments: PaymentProvider, auth: AuthContext) {
  const known = await findBillingCustomer(deps.db, auth, PROVIDER);
  if (known !== null) return known;
  const workspaceRef = toPublicId("workspace", auth.workspaceId);
  const created = await payments.createCustomer({ workspaceRef, idempotencyKey: `customer:${workspaceRef}` });
  await insertBillingCustomer(deps.db, auth, { provider: PROVIDER, customerId: created.customerId }, deps.clock.now());
  // Read back: a workspace linked meanwhile keeps the customer it got first.
  return (await findBillingCustomer(deps.db, auth, PROVIDER)) ?? created.customerId;
}

/** What became of a webhook's event; the counter of the webhooks counts by it. */
export type PaymentEventResult =
  | "applied"
  | "duplicate"
  | "ignored"
  | "no_invoice"
  | "unknown_invoice"
  | "not_paid"
  | "unknown_price"
  | "unknown_customer";

/**
 * Acts on a verified event of the provider: a completed checkout or a paid invoice reads the invoice again from the
 * provider and, when it is paid, for a price of ours and a customer of ours, applies it to that customer's workspace
 * only. Any other event is ignored with a log line.
 */
export async function receivePaymentEvent(
  deps: Pick<Deps, "db" | "clock" | "logger" | "payments">,
  event: PaymentEvent,
): Promise<{ result: PaymentEventResult; entries: CreditEntryCounts }> {
  const payments = deps.payments;
  const nothing = (result: PaymentEventResult, fields: Record<string, string> = {}) => {
    // ADR-0014: the provider's ids and the event's name only, never the customer's data.
    deps.logger.info("payment event not applied", { eventId: event.eventId, result, ...fields });
    return { result, entries: {} };
  };
  if (payments === undefined) throw new Error("a payment event arrived on a server without a payment provider");
  if (event.kind === "ignored") return nothing("ignored", { type: event.type });
  if (event.invoiceId === null) return nothing("no_invoice");

  const invoice = await payments.findInvoice(event.invoiceId);
  if (invoice === null) return nothing("unknown_invoice", { invoiceId: event.invoiceId });
  if (!invoice.paid) return nothing("not_paid", { invoiceId: invoice.invoiceId });
  if (invoice.plan === null) return nothing("unknown_price", { invoiceId: invoice.invoiceId });
  const workspaceId = await dangerouslyFindWorkspaceOfCustomer(deps.db, {
    provider: PROVIDER,
    customerId: invoice.customerId,
  });
  if (workspaceId === null) return nothing("unknown_customer", { invoiceId: invoice.invoiceId });

  const applied = await applyPaidInvoice(
    deps,
    { workspaceId },
    {
      plan: invoice.plan,
      invoiceId: invoice.invoiceId,
      periodStart: invoice.periodStart,
      periodEnd: invoice.periodEnd,
      actor: PROVIDER_ACTOR,
    },
  );
  // The workspace was linked to the customer and is never deleted; a ledger refusal here is a bug, retried by the
  // provider once fixed.
  if (!applied.ok) throw new Error(`applying a paid invoice failed: ${applied.error.code}`);
  const { changed, grantedMillicredits, entries } = applied.value;
  if (!changed && grantedMillicredits === 0) return { result: "duplicate", entries };
  deps.logger.info("paid invoice applied", {
    workspaceId: toPublicId("workspace", workspaceId),
    invoiceId: invoice.invoiceId,
    plan: invoice.plan,
    planChanged: changed,
    grantedMillicredits,
  });
  return { result: "applied", entries };
}
