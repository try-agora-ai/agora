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
 * when none of ours, and on a `cycle` invoice), and `periodStart` the moment of the change. ADR-0161: `top_up` is a
 * pack of credits, bought at a checkout or charged by the automatic top-up: `plan` is `null`, `topUpCredits` the pack's
 * credits and `topUpChargeId` the automatic top-up's charge it paid (absent on a pack bought at a checkout).
 */
export type PaymentInvoice = {
  invoiceId: string;
  customerId: string;
  paid: boolean;
  reason: "cycle" | "plan_change" | "top_up";
  plan: PaidPlan | null;
  fromPlan: PaidPlan | null;
  periodStart: Date;
  periodEnd: Date;
  topUpCredits?: number;
  topUpChargeId?: string;
};

/**
 * ADR-0161: what became of an automatic top-up's charge to the saved card. `declined` is the provider's final word:
 * its invoice was voided and can never be paid. `no_payment_method` found no card to charge, before any call of the
 * charge itself. A `paid` invoice is granted by its id, once, whichever of the charge and the webhook arrives first.
 */
export type TopUpCharge =
  | { outcome: "paid"; invoiceId: string }
  | { outcome: "declined"; invoiceId: string }
  | { outcome: "no_payment_method" }
  /**
   * The try ran past its deadline (`onTime` said no) before creating or paying the invoice, and stopped: it charged
   * nothing more, and the charge stays as it was, for a later try or the operator.
   */
  | { outcome: "expired" };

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
  /**
   * ADR-0161: a hosted checkout of one top-up pack, paid once, whose paid invoice names the pack's credits; the card is
   * typed on the provider's page.
   */
  startTopUpCheckout(input: {
    customerId: string;
    workspaceRef: string;
    credits: number;
    amountUsdCents: number;
    successUrl: string;
    cancelUrl: string;
  }): Promise<{ url: string }>;
  /**
   * ADR-0161: charges an automatic top-up's pack to the customer's saved card, off session, with an invoice that names
   * the pack's credits and `chargeId`. Every call to the provider carries a key derived from `idempotencyKey`, so the
   * same charge asked again (after a crash or a timeout) is the same charge, never a second one.
   */
  chargeTopUp(input: {
    customerId: string;
    workspaceRef: string;
    chargeId: string;
    credits: number;
    amountUsdCents: number;
    idempotencyKey: string;
    /**
     * ADR-0161: whether the try is still within its deadline, asked right before creating and before paying the
     * invoice: a try suspended past it never creates nor pays one, so the operator may settle a charge with no invoice.
     */
    onTime: () => boolean;
  }): Promise<TopUpCharge>;
  /**
   * ADR-0161: the invoice of an automatic top-up's charge (`chargeId`) of the customer, as the provider has it now:
   * `paid`, `void` (can never be paid), `draft` (not finalized: deleting it makes it unpayable), or `open` (anything
   * else, which could still be paid); `null` when the search finds none. For the operator settling a charge whose fate
   * was never told.
   */
  findTopUpInvoice(input: {
    customerId: string;
    chargeId: string;
  }): Promise<{ invoiceId: string; state: "paid" | "open" | "void" | "draft" } | null>;
  /** ADR-0161: deletes a draft top-up invoice, so it can never be paid; fails when the provider does not delete it. */
  deleteTopUpDraft(input: { invoiceId: string }): Promise<void>;
  /** ADR-0161: voids a top-up invoice not paid, so it can never be paid; fails when the provider does not void it. */
  voidTopUpInvoice(input: { invoiceId: string; idempotencyKey: string }): Promise<void>;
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
    | "change_plan"
    | "charge_top_up";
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
