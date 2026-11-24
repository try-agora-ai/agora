import type {
  PaidPlan,
  PaymentEvent,
  PaymentInvoice,
  PaymentProvider,
  PaymentSubscription,
} from "../../ports/payment-provider.ts";

/** The signature the fake accepts on a webhook; any other is refused, as a forged one at the provider. */
export const FAKE_PAYMENT_SIGNATURE = "fake-payment-signature";

/**
 * The payment provider in memory: it keeps the customers, checkouts, portals and plan changes it was asked for, answers
 * the invoices and subscriptions a test wrote, and reads the webhooks it wrote (`webhookBody`), signed with
 * `FAKE_PAYMENT_SIGNATURE`. A plan change moves the subscription's plan, as the provider would.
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
