import type { PaidPlan, PaymentEvent, PaymentInvoice, PaymentProvider } from "../../ports/payment-provider.ts";

/** The signature the fake accepts on a webhook; any other is refused, as a forged one at the provider. */
export const FAKE_PAYMENT_SIGNATURE = "fake-payment-signature";

/**
 * The payment provider in memory: it keeps the customers and checkouts it was asked for, answers the invoices a test
 * wrote, and reads the webhooks it wrote (`webhookBody`), signed with `FAKE_PAYMENT_SIGNATURE`.
 */
export class FakePaymentProvider implements PaymentProvider {
  readonly customers: Array<{ customerId: string; workspaceRef: string; idempotencyKey: string }> = [];
  readonly checkouts: Array<{ customerId: string; plan: PaidPlan; workspaceRef: string; successUrl: string }> = [];
  readonly invoices = new Map<string, PaymentInvoice>();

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
}
