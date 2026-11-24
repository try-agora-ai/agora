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
  /** `type` is the provider's name of the event, for the log: never anything of the customer. */
  | { kind: "ignored"; eventId: string; type: string };

/** An invoice as the provider has it now. `plan` is `null` when no line is the price of one of our plans. */
export type PaymentInvoice = {
  invoiceId: string;
  customerId: string;
  paid: boolean;
  plan: PaidPlan | null;
  periodStart: Date;
  periodEnd: Date;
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
};

export class PaymentProviderError extends Error {
  readonly operation: "create_customer" | "start_checkout" | "find_invoice" | "ensure_price";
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
