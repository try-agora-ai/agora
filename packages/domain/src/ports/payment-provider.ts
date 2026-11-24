// ADR-0150: the payment provider charges; the credit balance stays in our ledger (ADR-0146). The first implementation
// is Stripe, over its REST API; no type of it appears here, and no card data ever passes through the Agora.

/** The paid plans the provider sells: the catalog's plans with a monthly price (ADR-0149). */
export const PAID_PLANS = ["starter", "growth", "scale"] as const;
export type PaidPlan = (typeof PAID_PLANS)[number];

/**
 * What a webhook of the provider tells, already verified and translated. A checkout completed or an invoice paid
 * names only the invoice: the invoice is read again from the provider (`findInvoice`), so a late or repeated event
 * acts on what the invoice is now, not on what the event carried.
 */
export type PaymentEvent =
  | { kind: "checkout_completed"; eventId: string; invoiceId: string | null }
  | { kind: "invoice_paid"; eventId: string; invoiceId: string }
  /** ADR-0152: a payment of the invoice failed; read again, it may have been paid since. */
  | { kind: "payment_failed"; eventId: string; invoiceId: string }
  /** ADR-0152: a subscription ended; read again (`findSubscription`) for when, and whose. */
  | { kind: "subscription_ended"; eventId: string; subscriptionId: string }
  /** `type` is the provider's name of the event, for the log: never anything of the customer. */
  | { kind: "ignored"; eventId: string; type: string };

/**
 * An invoice as the provider has it now. `plan` is `null` when no line is the price of one of our plans. `reason` is
 * `cycle` for a subscription's period (the first, or a renewal) and `plan_change` for the proration of a plan changed
 * mid-cycle (ADR-0152): then `plan` is the plan changed to, `fromPlan` the plan whose unused time it credited (`null`
 * when none of ours, and on a `cycle` invoice), and `periodStart` the moment of the change.
 */
export type PaymentInvoice = {
  invoiceId: string;
  customerId: string;
  paid: boolean;
  reason: "cycle" | "plan_change";
  plan: PaidPlan | null;
  fromPlan: PaidPlan | null;
  periodStart: Date;
  periodEnd: Date;
};

/**
 * ADR-0152: a subscription as the provider has it now. `live` while it charges (active, past due or in trial); `endedAt`
 * once it ended. `plan` is `null` when its price is not one of our plans.
 */
export type PaymentSubscription = {
  subscriptionId: string;
  customerId: string;
  plan: PaidPlan | null;
  live: boolean;
  endedAt: Date | null;
};

export type PaymentProvider = {
  /**
   * Creates the provider's customer of a workspace, named by its public id only: no person's name or email. The same
   * `idempotencyKey` within a day gives the same customer, so two first checkouts at once make one.
   */
  createCustomer(input: { workspaceRef: string; idempotencyKey: string }): Promise<{ customerId: string }>;
  /** A hosted checkout of `plan`'s monthly subscription for the customer; the card is typed on the provider's page. */
  startCheckout(input: {
    customerId: string;
    plan: PaidPlan;
    workspaceRef: string;
    successUrl: string;
    cancelUrl: string;
  }): Promise<{ url: string }>;
  /**
   * Verifies and translates a webhook: `null` when its signature does not hold, or is too old, which the caller
   * answers without reading anything.
   */
  readWebhook(rawBody: string, headers: { signature: string | null }): Promise<PaymentEvent | null>;
  /** The invoice as the provider has it now; `null` when it does not exist. */
  findInvoice(invoiceId: string): Promise<PaymentInvoice | null>;
  /**
   * ADR-0152: a session of the provider's hosted portal for the customer (card, invoices, cancellation), coming back to
   * `returnUrl`.
   */
  openPortal(input: { customerId: string; returnUrl: string }): Promise<{ url: string }>;
  /** ADR-0152: the customer's live subscription, if any. */
  findLiveSubscription(customerId: string): Promise<PaymentSubscription | null>;
  /** ADR-0152: the subscription as the provider has it now; `null` when it does not exist. */
  findSubscription(subscriptionId: string): Promise<PaymentSubscription | null>;
  /**
   * ADR-0152: moves the subscription to `plan`. `now` charges the proration at once and changes only if it is paid;
   * `period_end` changes the price without proration, so the next renewal charges the new plan.
   */
  changeSubscriptionPlan(input: {
    subscriptionId: string;
    plan: PaidPlan;
    when: "now" | "period_end";
    idempotencyKey: string;
  }): Promise<void>;
};

export class PaymentProviderError extends Error {
  readonly operation:
    | "create_customer"
    | "start_checkout"
    | "find_invoice"
    | "ensure_price"
    | "open_portal"
    | "find_subscription"
    | "change_plan";
  readonly status: number | null;
  constructor(operation: PaymentProviderError["operation"], status: number | null) {
    super(
      `The payment provider failed to ${operation.replaceAll("_", " ")}${status === null ? "" : ` (status ${status})`}`,
    );
    this.name = "PaymentProviderError";
    this.operation = operation;
    this.status = status;
  }
}
