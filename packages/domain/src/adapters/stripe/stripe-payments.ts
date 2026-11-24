import { createHmac, timingSafeEqual } from "node:crypto";
import {
  PAID_PLANS,
  type PaidPlan,
  type PaymentEvent,
  type PaymentInvoice,
  type PaymentProvider,
  PaymentProviderError,
} from "../../ports/payment-provider.ts";

// ADR-0150: Stripe through its REST API with fetch, so no SDK enters the dependencies; only this file knows Stripe.
// The API version is fixed here: the shape of an invoice changes between versions, and the account's default must
// not change what we read.

const STRIPE_API = "https://api.stripe.com";
export const STRIPE_API_VERSION = "2025-03-31.basil";
const DEFAULT_TIMEOUT_MS = 10_000;
/** Stripe's own tolerance: a signed webhook older than this is refused, so a captured one cannot be replayed later. */
const SIGNATURE_TOLERANCE_SECONDS = 300;

type StripeOptions = {
  secretKey: string;
  /** Only the tests change it, to a fake Stripe at the network edge. */
  baseUrl?: string;
  timeoutMs?: number;
};

export type StripePaymentsOptions = StripeOptions & {
  webhookSecret: string;
  /** The Stripe price of each paid plan (`price_…`), from the configuration. */
  prices: Record<PaidPlan, string>;
  /** The clock the webhook's timestamp is checked against. */
  now: () => Date;
};

type Form = Array<[string, string]>;

async function call(
  options: StripeOptions,
  operation: PaymentProviderError["operation"],
  request: { method: "GET" | "POST"; path: string; form?: Form; idempotencyKey?: string },
): Promise<{ status: number; body: unknown }> {
  const query = request.method === "GET" && request.form ? `?${new URLSearchParams(request.form)}` : "";
  let response: Response;
  let body: unknown;
  try {
    response = await fetch(`${options.baseUrl ?? STRIPE_API}${request.path}${query}`, {
      method: request.method,
      headers: {
        authorization: `Bearer ${options.secretKey}`,
        "stripe-version": STRIPE_API_VERSION,
        ...(request.method === "POST" && { "content-type": "application/x-www-form-urlencoded" }),
        ...(request.idempotencyKey && { "idempotency-key": request.idempotencyKey }),
      },
      ...(request.method === "POST" && { body: new URLSearchParams(request.form ?? []).toString() }),
      signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
    body = await response.json();
  } catch {
    // Stripe's message can quote what was sent; only the operation goes into ours.
    throw new PaymentProviderError(operation, null);
  }
  return { status: response.status, body };
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const seconds = (value: unknown): Date | null => (typeof value === "number" ? new Date(value * 1000) : null);

/** The plan whose price `priceId` is, if any. */
function planOfPrice(prices: Record<PaidPlan, string>, priceId: string | null): PaidPlan | null {
  return PAID_PLANS.find((plan) => prices[plan] === priceId) ?? null;
}

/** Checks the `Stripe-Signature` header (`t=…,v1=…`) against the exact body, in constant time. */
function signatureHolds(secret: string, rawBody: string, header: string | null, now: Date): boolean {
  if (header === null) return false;
  const parts = header.split(",").map((part) => {
    const at = part.indexOf("=");
    return at < 0 ? { key: part, value: "" } : { key: part.slice(0, at), value: part.slice(at + 1) };
  });
  const timestamp = Number(parts.find(({ key }) => key === "t")?.value);
  if (!Number.isInteger(timestamp)) return false;
  if (Math.abs(now.getTime() / 1000 - timestamp) > SIGNATURE_TOLERANCE_SECONDS) return false;
  const expected = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest();
  return parts.some(({ key, value }) => {
    if (key !== "v1" || !/^[0-9a-f]{64}$/.test(value)) return false;
    return timingSafeEqual(expected, Buffer.from(value, "hex"));
  });
}

/** Translates a verified event; anything that is not a completed checkout or a paid invoice is `ignored`. */
function translate(event: unknown): PaymentEvent | null {
  if (!isObject(event)) return null;
  const eventId = text(event.id);
  const type = text(event.type);
  const object = isObject(event.data) && isObject(event.data.object) ? event.data.object : null;
  if (eventId === null || type === null || object === null) return null;
  if (type === "checkout.session.completed") {
    return { kind: "checkout_completed", eventId, invoiceId: text(object.invoice) };
  }
  if (type === "invoice.paid") {
    const invoiceId = text(object.id);
    if (invoiceId !== null) return { kind: "invoice_paid", eventId, invoiceId };
  }
  return { kind: "ignored", eventId, type };
}

/** The invoice's subscription line: its price and its period (with this API version, `pricing.price_details`). */
function readInvoice(prices: Record<PaidPlan, string>, invoice: unknown): PaymentInvoice | null {
  if (!isObject(invoice)) return null;
  const invoiceId = text(invoice.id);
  const customerId = text(invoice.customer);
  const lines = isObject(invoice.lines) && Array.isArray(invoice.lines.data) ? invoice.lines.data : [];
  const ours = lines
    .filter(isObject)
    .map((line) => {
      const details = isObject(line.pricing) && isObject(line.pricing.price_details) ? line.pricing.price_details : {};
      const period = isObject(line.period) ? line.period : {};
      return {
        plan: planOfPrice(prices, text(details.price)),
        start: seconds(period.start),
        end: seconds(period.end),
      };
    })
    .find((line) => line.plan !== null && line.start !== null && line.end !== null);
  const periodStart = ours?.start ?? seconds(invoice.period_start);
  const periodEnd = ours?.end ?? seconds(invoice.period_end);
  if (invoiceId === null || customerId === null || periodStart === null || periodEnd === null) return null;
  return {
    invoiceId,
    customerId,
    paid: invoice.status === "paid",
    plan: ours?.plan ?? null,
    periodStart,
    periodEnd,
  };
}

export function createStripePayments(options: StripePaymentsOptions): PaymentProvider {
  return {
    async createCustomer({ workspaceRef, idempotencyKey }) {
      const { status, body } = await call(options, "create_customer", {
        method: "POST",
        path: "/v1/customers",
        form: [
          ["description", `Agora ${workspaceRef}`],
          ["metadata[workspace_id]", workspaceRef],
        ],
        idempotencyKey,
      });
      const customerId = isObject(body) ? text(body.id) : null;
      if (status !== 200 || customerId === null) throw new PaymentProviderError("create_customer", status);
      return { customerId };
    },

    async startCheckout({ customerId, plan, workspaceRef, successUrl, cancelUrl }) {
      const { status, body } = await call(options, "start_checkout", {
        method: "POST",
        path: "/v1/checkout/sessions",
        form: [
          ["mode", "subscription"],
          ["customer", customerId],
          ["line_items[0][price]", options.prices[plan]],
          ["line_items[0][quantity]", "1"],
          ["client_reference_id", workspaceRef],
          ["subscription_data[metadata][workspace_id]", workspaceRef],
          ["success_url", successUrl],
          ["cancel_url", cancelUrl],
        ],
      });
      const url = isObject(body) ? text(body.url) : null;
      if (status !== 200 || url === null) throw new PaymentProviderError("start_checkout", status);
      return { url };
    },

    async readWebhook(rawBody, headers) {
      if (!signatureHolds(options.webhookSecret, rawBody, headers.signature, options.now())) return null;
      try {
        return translate(JSON.parse(rawBody));
      } catch {
        return null;
      }
    },

    async findInvoice(invoiceId) {
      const { status, body } = await call(options, "find_invoice", {
        method: "GET",
        path: `/v1/invoices/${encodeURIComponent(invoiceId)}`,
      });
      if (status === 404) return null;
      const invoice = status === 200 ? readInvoice(options.prices, body) : null;
      if (invoice === null) throw new PaymentProviderError("find_invoice", status);
      return invoice;
    },
  };
}

export type PlanPrice = { plan: PaidPlan; name: string; monthlyUsdCents: number };

/**
 * The operator's check of the plans' prices in Stripe (ADR-0150): each plan's price is found by its lookup key, and
 * created with its product when there is none. A price that exists with another amount is reported, never changed:
 * Stripe prices are immutable, and replacing one is a decision of its own.
 */
export async function ensureStripePlanPrices(
  options: StripeOptions,
  plans: readonly PlanPrice[],
): Promise<Array<{ plan: PaidPlan; priceId: string; outcome: "created" | "found" | "differs" }>> {
  const results = [];
  for (const plan of plans) {
    const lookupKey = `agora_test_${plan.plan}_monthly`;
    const found = await call(options, "ensure_price", {
      method: "GET",
      path: "/v1/prices",
      form: [
        ["lookup_keys[]", lookupKey],
        ["active", "true"],
      ],
    });
    const list = isObject(found.body) && Array.isArray(found.body.data) ? found.body.data.filter(isObject) : null;
    if (found.status !== 200 || list === null) throw new PaymentProviderError("ensure_price", found.status);
    const [existing] = list;
    const existingId = existing ? text(existing.id) : null;
    if (existing && existingId) {
      const recurring = isObject(existing.recurring) ? existing.recurring : {};
      const same =
        existing.unit_amount === plan.monthlyUsdCents && existing.currency === "usd" && recurring.interval === "month";
      results.push({ plan: plan.plan, priceId: existingId, outcome: same ? ("found" as const) : ("differs" as const) });
      continue;
    }
    const created = await call(options, "ensure_price", {
      method: "POST",
      path: "/v1/prices",
      form: [
        ["product_data[name]", plan.name],
        ["unit_amount", String(plan.monthlyUsdCents)],
        ["currency", "usd"],
        ["recurring[interval]", "month"],
        ["lookup_key", lookupKey],
      ],
      idempotencyKey: `ensure_price:${lookupKey}:${plan.monthlyUsdCents}`,
    });
    const priceId = isObject(created.body) ? text(created.body.id) : null;
    if (created.status !== 200 || priceId === null) throw new PaymentProviderError("ensure_price", created.status);
    results.push({ plan: plan.plan, priceId, outcome: "created" as const });
  }
  return results;
}
