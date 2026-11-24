import type {
  PaidPlan,
  PaymentEvent,
  PaymentInvoice,
  PaymentProvider,
  PaymentSubscription,
  TopUpCharge,
} from "../../ports/payment-provider.ts";

/** The signature the fake accepts on a webhook; any other is refused, as a forged one at the provider. */
export const FAKE_PAYMENT_SIGNATURE = "fake-payment-signature";

/**
 * The payment provider in memory: it keeps the customers, checkouts, portals and plan changes it was asked for, answers
 * the invoices and subscriptions a test wrote, and reads the webhooks it wrote (`webhookBody`), signed with
 * `FAKE_PAYMENT_SIGNATURE`. A plan change moves the subscription's plan, as the provider would. ADR-0161: a top-up
 * charge is kept once per idempotency key, as the provider does, and answers what `card` says; a paid one writes its
 * paid invoice, a declined one its open invoice.
 */
export class FakePaymentProvider implements PaymentProvider {
  readonly customers: Array<{ customerId: string; workspaceRef: string; idempotencyKey: string }> = [];
  readonly checkouts: Array<{ customerId: string; plan: PaidPlan; workspaceRef: string; successUrl: string }> = [];
  readonly invoices = new Map<string, PaymentInvoice>();
  readonly subscriptions = new Map<string, PaymentSubscription>();
  readonly portals: Array<{ customerId: string; returnUrl: string }> = [];
  readonly planChanges: Array<{
    subscriptionId: string;
    plan: PaidPlan;
    when: "now" | "period_end";
    idempotencyKey: string;
  }> = [];

  readonly topUpCheckouts: Array<{ customerId: string; credits: number; amountUsdCents: number }> = [];
  /** ADR-0161: each charge the provider made, once per idempotency key. */
  readonly topUpCharges: Array<{
    customerId: string;
    chargeId: string;
    credits: number;
    amountUsdCents: number;
    idempotencyKey: string;
    result: TopUpCharge;
    /** When the provider debited the card, by `clock`; `null` when it did not. */
    paidAt: Date | null;
  }> = [];
  /** The provider's clock: when a charge is paid. Tests set it to their own. */
  clock: () => Date = () => new Date();
  /** ADR-0161: the top-up invoices voided, by the charge's decline or by the operator. */
  readonly voided = new Set<string>();
  /**
   * What the saved card does with the next charges; `unreachable` throws, as the provider being down; `paid_unanswered`
   * pays and then throws, as an answer lost on the way back; `draft_unanswered` creates the invoice and then throws
   * before finalizing it, leaving a draft.
   */
  card: "pays" | "declines" | "missing" | "unreachable" | "paid_unanswered" | "draft_unanswered" = "pays";
  /** ADR-0161: the top-up invoices left as drafts, and those deleted. */
  readonly drafts = new Set<string>();
  readonly deleted = new Set<string>();
  private invoiceCount = 0;

  async startTopUpCheckout(input: {
    customerId: string;
    workspaceRef: string;
    credits: number;
    amountUsdCents: number;
    successUrl: string;
    cancelUrl: string;
  }) {
    this.topUpCheckouts.push({
      customerId: input.customerId,
      credits: input.credits,
      amountUsdCents: input.amountUsdCents,
    });
    return { url: `https://checkout.fake/t/${this.topUpCheckouts.length}` };
  }

  private gate: Promise<void> | null = null;
  /** How many charges wait at the gate now. */
  waitingCharges = 0;

  /**
   * Holds the next charge at its start, before the card is read, until `release`: a slow first try that another one
   * overtakes. One charge takes the gate; the others pass.
   */
  holdNextCharge(): { release: () => void } {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.gate = promise;
    return { release: resolve };
  }

  async chargeTopUp(input: {
    customerId: string;
    workspaceRef: string;
    chargeId: string;
    credits: number;
    amountUsdCents: number;
    idempotencyKey: string;
    onTime: () => boolean;
  }): Promise<TopUpCharge> {
    const gate = this.gate;
    this.gate = null;
    if (gate !== null) {
      this.waitingCharges++;
      await gate;
      this.waitingCharges--;
    }
    // As the adapter, the saved card is looked up before the charge's own calls are replayed.
    if (this.card === "missing") return { outcome: "no_payment_method" };
    const known = this.topUpCharges.find((charge) => charge.idempotencyKey === input.idempotencyKey);
    if (known) return known.result;
    if (this.card === "unreachable") throw new Error("FakePaymentProvider: the provider is down");
    // As the adapter, a try past its deadline creates no invoice.
    if (!input.onTime()) return { outcome: "expired" };
    this.invoiceCount++;
    const invoiceId = `in_top_up_${this.invoiceCount}`;
    const paid = this.card === "pays" || this.card === "paid_unanswered";
    const result: TopUpCharge = { outcome: paid ? "paid" : "declined", invoiceId };
    const { workspaceRef: _, onTime: __, ...charge } = input;
    const now = this.clock();
    this.topUpCharges.push({ ...charge, result, paidAt: paid ? now : null });
    if (!paid) this.voided.add(invoiceId);
    this.invoices.set(invoiceId, {
      invoiceId,
      customerId: input.customerId,
      paid,
      reason: "top_up",
      plan: null,
      fromPlan: null,
      periodStart: now,
      periodEnd: now,
      topUpCredits: input.credits,
      topUpChargeId: input.chargeId,
    });
    if (this.card === "paid_unanswered") throw new Error("FakePaymentProvider: the answer was lost");
    if (this.card === "draft_unanswered") {
      this.drafts.add(invoiceId);
      this.voided.delete(invoiceId);
      this.topUpCharges.pop();
      throw new Error("FakePaymentProvider: the try stopped before finalizing");
    }
    return result;
  }

  async findTopUpInvoice(input: { customerId: string; chargeId: string }) {
    const invoice = [...this.invoices.values()].find(
      (one) => one.customerId === input.customerId && one.topUpChargeId === input.chargeId,
    );
    if (invoice === undefined) return null;
    if (this.deleted.has(invoice.invoiceId)) return null;
    const state = invoice.paid
      ? "paid"
      : this.voided.has(invoice.invoiceId)
        ? "void"
        : this.drafts.has(invoice.invoiceId)
          ? "draft"
          : "open";
    return { invoiceId: invoice.invoiceId, state } as const;
  }

  async voidTopUpInvoice(input: { invoiceId: string; idempotencyKey: string }) {
    const invoice = this.invoices.get(input.invoiceId);
    // As Stripe: only a finalized, unpaid invoice is voided.
    if (invoice === undefined || invoice.paid || this.drafts.has(input.invoiceId)) {
      throw new Error("FakePaymentProvider: only a finalized unpaid invoice is voided");
    }
    this.voided.add(input.invoiceId);
  }

  /** `failDelete` makes the next delete fail, as the provider refusing it. */
  failDelete = false;

  async deleteTopUpDraft(input: { invoiceId: string }) {
    if (this.failDelete || !this.drafts.has(input.invoiceId)) {
      throw new Error("FakePaymentProvider: only a draft is deleted");
    }
    this.deleted.add(input.invoiceId);
  }

  async createCustomer(input: { workspaceRef: string; idempotencyKey: string }) {
    const known = this.customers.find((customer) => customer.idempotencyKey === input.idempotencyKey);
    if (known) return { customerId: known.customerId };
    const customerId = `cus_fake_${this.customers.length + 1}`;
    this.customers.push({ customerId, ...input });
    return { customerId };
  }

  async startCheckout(input: {
    customerId: string;
    plan: PaidPlan;
    workspaceRef: string;
    successUrl: string;
    cancelUrl: string;
  }) {
    const { cancelUrl: _, ...kept } = input;
    this.checkouts.push(kept);
    return { url: `https://checkout.fake/c/${this.checkouts.length}` };
  }

  private readonly sent = new Map<string, PaymentEvent>();

  /** The body of a webhook telling `event`, as the provider would post it; sign it with `FAKE_PAYMENT_SIGNATURE`. */
  webhookBody(event: PaymentEvent): string {
    const body = JSON.stringify(event);
    this.sent.set(body, event);
    return body;
  }

  async readWebhook(rawBody: string, headers: { signature: string | null }): Promise<PaymentEvent | null> {
    if (headers.signature !== FAKE_PAYMENT_SIGNATURE) return null;
    const event = this.sent.get(rawBody);
    if (event === undefined) throw new Error("FakePaymentProvider: a webhook body it never wrote");
    return event;
  }

  async findInvoice(invoiceId: string) {
    return this.invoices.get(invoiceId) ?? null;
  }

  async openPortal(input: { customerId: string; returnUrl: string }) {
    this.portals.push(input);
    return { url: `https://portal.fake/p/${this.portals.length}` };
  }

  async findLiveSubscription(customerId: string) {
    return [...this.subscriptions.values()].find((sub) => sub.customerId === customerId && sub.live) ?? null;
  }

  async findSubscription(subscriptionId: string) {
    return this.subscriptions.get(subscriptionId) ?? null;
  }

  async changeSubscriptionPlan(input: {
    subscriptionId: string;
    plan: PaidPlan;
    when: "now" | "period_end";
    idempotencyKey: string;
  }) {
    const subscription = this.subscriptions.get(input.subscriptionId);
    if (!subscription) throw new Error("FakePaymentProvider: a plan change of a subscription it does not have");
    this.planChanges.push(input);
    this.subscriptions.set(input.subscriptionId, { ...subscription, plan: input.plan });
  }
}
