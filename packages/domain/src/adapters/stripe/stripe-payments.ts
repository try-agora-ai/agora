import { createHmac, timingSafeEqual } from "node:crypto";
import {
  PAID_PLANS,
  type PaidPlan,
  type PaymentEvent,
  type PaymentInvoice,
  type PaymentProvider,
  PaymentProviderError,
  type PaymentSubscription,
  type TopUpCharge,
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
  request: { method: "GET" | "POST" | "DELETE"; path: string; form?: Form; idempotencyKey?: string },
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

/**
 * Translates a verified event; anything that is not a completed checkout, an invoice paid or failed, or a subscription
 * deleted is `ignored`.
 */
function translate(event: unknown): PaymentEvent | null {
  if (!isObject(event)) return null;
  const eventId = text(event.id);
  const type = text(event.type);
  const object = isObject(event.data) && isObject(event.data.object) ? event.data.object : null;
  if (eventId === null || type === null || object === null) return null;
  if (type === "checkout.session.completed") {
    return { kind: "checkout_completed", eventId, invoiceId: text(object.invoice) };
  }
  const objectId = text(object.id);
  if (objectId !== null) {
    if (type === "invoice.paid") return { kind: "invoice_paid", eventId, invoiceId: objectId };
    if (type === "invoice.payment_failed") return { kind: "payment_failed", eventId, invoiceId: objectId };
    if (type === "customer.subscription.deleted") {
      return { kind: "subscription_ended", eventId, subscriptionId: objectId };
    }
  }
  return { kind: "ignored", eventId, type };
}

/** ADR-0161: the metadata our top-up invoices carry; written by our server with the secret key, never by the customer. */
const TOP_UP_CREDITS = "agora_top_up_credits";
const TOP_UP_CHARGE = "agora_top_up_charge";

/** A top-up invoice's credits and, for an automatic top-up, its charge; `null` on any other invoice. */
function readTopUp(metadata: unknown): { topUpCredits: number; topUpChargeId?: string } | null {
  if (!isObject(metadata)) return null;
  const credits = text(metadata[TOP_UP_CREDITS]);
  if (credits === null || !/^[1-9]\d{0,8}$/.test(credits)) return null;
  const charge = text(metadata[TOP_UP_CHARGE]);
  return { topUpCredits: Number(credits), ...(charge !== null && { topUpChargeId: charge }) };
}

/** The id of a payment method, expanded or not. */
const paymentMethodId = (value: unknown) => (isObject(value) ? text(value.id) : text(value));

/**
 * The invoice's subscription line: its price and its period (with this API version, `pricing.price_details`). A
 * proration (`billing_reason` `subscription_update`, ADR-0152) has a negative line for the time left on the old price
 * and a positive one for the new: the positive one is the plan changed to, and its period starts at the change.
 */
function readInvoice(prices: Record<PaidPlan, string>, invoice: unknown): PaymentInvoice | null {
  if (!isObject(invoice)) return null;
  const invoiceId = text(invoice.id);
  const customerId = text(invoice.customer);
  const topUp = readTopUp(invoice.metadata);
  if (topUp !== null) {
    const periodStart = seconds(invoice.period_start);
    const periodEnd = seconds(invoice.period_end);
    if (invoiceId === null || customerId === null || periodStart === null || periodEnd === null) return null;
    return {
      invoiceId,
      customerId,
      paid: invoice.status === "paid",
      reason: "top_up",
      plan: null,
      fromPlan: null,
      periodStart,
      periodEnd,
      ...topUp,
    };
  }
  const reason = invoice.billing_reason === "subscription_update" ? "plan_change" : "cycle";
  const lines = isObject(invoice.lines) && Array.isArray(invoice.lines.data) ? invoice.lines.data : [];
  const read = lines.filter(isObject).map((line) => {
    const details = isObject(line.pricing) && isObject(line.pricing.price_details) ? line.pricing.price_details : {};
    const period = isObject(line.period) ? line.period : {};
    return {
      plan: planOfPrice(prices, text(details.price)),
      start: seconds(period.start),
      end: seconds(period.end),
      charged: typeof line.amount !== "number" || line.amount > 0,
    };
  });
  const ours = read.find(
    (line) => line.plan !== null && line.start !== null && line.end !== null && (reason === "cycle" || line.charged),
  );
  // The credited line of a proration: the plan changed from.
  const credited = reason === "plan_change" ? read.find((line) => line.plan !== null && !line.charged) : undefined;
  const periodStart = ours?.start ?? seconds(invoice.period_start);
  const periodEnd = ours?.end ?? seconds(invoice.period_end);
  if (invoiceId === null || customerId === null || periodStart === null || periodEnd === null) return null;
  return {
    invoiceId,
    customerId,
    paid: invoice.status === "paid",
    reason,
    plan: ours?.plan ?? null,
    fromPlan: credited?.plan ?? null,
    periodStart,
    periodEnd,
  };
}

/**
 * ADR-0152: an upgrade charges the proration at once and changes only if it is paid; a downgrade changes the price
 * with no proration, so the next renewal charges the smaller plan.
 */
function proration(when: "now" | "period_end"): Form {
  if (when === "period_end") return [["proration_behavior", "none"]];
  return [
    ["proration_behavior", "always_invoice"],
    ["payment_behavior", "pending_if_incomplete"],
  ];
}

/** Stripe's statuses of a subscription that still charges. */
const LIVE = ["active", "past_due", "trialing"];

/** A subscription with its first item's price; `itemId` is what a plan change moves. */
function readSubscription(
  prices: Record<PaidPlan, string>,
  subscription: unknown,
): (PaymentSubscription & { itemId: string | null }) | null {
  if (!isObject(subscription)) return null;
  const subscriptionId = text(subscription.id);
  const customerId = text(subscription.customer);
  if (subscriptionId === null || customerId === null) return null;
  const items = isObject(subscription.items) && Array.isArray(subscription.items.data) ? subscription.items.data : [];
  const item = items.find(isObject);
  const price = item && isObject(item.price) ? text(item.price.id) : null;
  return {
    subscriptionId,
    customerId,
    plan: planOfPrice(prices, price),
    live: typeof subscription.status === "string" && LIVE.includes(subscription.status),
    endedAt: seconds(subscription.ended_at),
    itemId: item ? text(item.id) : null,
  };
}

/** ADR-0161: the card the customer's invoices are charged to: the customer's default, or the live subscription's. */
async function savedPaymentMethod(options: StripeOptions, customerId: string): Promise<string | null> {
  const customer = await call(options, "charge_top_up", {
    method: "GET",
    path: `/v1/customers/${encodeURIComponent(customerId)}`,
  });
  if (customer.status !== 200 || !isObject(customer.body)) {
    throw new PaymentProviderError("charge_top_up", customer.status);
  }
  const settings = isObject(customer.body.invoice_settings) ? customer.body.invoice_settings : {};
  const own = paymentMethodId(settings.default_payment_method);
  if (own !== null) return own;
  const subscriptions = await call(options, "charge_top_up", {
    method: "GET",
    path: "/v1/subscriptions",
    form: [
      ["customer", customerId],
      ["status", "active"],
      ["limit", "1"],
    ],
  });
  const list = isObject(subscriptions.body) && Array.isArray(subscriptions.body.data) ? subscriptions.body.data : null;
  if (subscriptions.status !== 200 || list === null) {
    throw new PaymentProviderError("charge_top_up", subscriptions.status);
  }
  const [subscription] = list.filter(isObject);
  return subscription ? paymentMethodId(subscription.default_payment_method) : null;
}

/**
 * ADR-0161: an invoice of the pack, charged to the saved card off session. Each step carries its own key derived from
 * the charge's, so the same charge asked again replays each step at Stripe instead of making a second invoice.
 */
async function chargeSavedCard(
  options: StripeOptions,
  input: {
    customerId: string;
    workspaceRef: string;
    chargeId: string;
    credits: number;
    amountUsdCents: number;
    idempotencyKey: string;
    onTime: () => boolean;
  },
): Promise<TopUpCharge> {
  const paymentMethod = await savedPaymentMethod(options, input.customerId);
  if (paymentMethod === null) return { outcome: "no_payment_method" };
  // ADR-0161: a try past its deadline creates no invoice: the operator may then settle a charge it finds none for.
  if (!input.onTime()) return { outcome: "expired" };
  const description = `Agora (test) automatic top-up, ${input.credits} credits`;
  const created = await call(options, "charge_top_up", {
    method: "POST",
    path: "/v1/invoices",
    form: [
      ["customer", input.customerId],
      ["collection_method", "charge_automatically"],
      ["auto_advance", "false"],
      ["pending_invoice_items_behavior", "exclude"],
      ["default_payment_method", paymentMethod],
      ["description", description],
      [`metadata[${TOP_UP_CREDITS}]`, String(input.credits)],
      [`metadata[${TOP_UP_CHARGE}]`, input.chargeId],
      ["metadata[workspace_id]", input.workspaceRef],
    ],
    idempotencyKey: `${input.idempotencyKey}:invoice`,
  });
  const invoiceId = isObject(created.body) ? text(created.body.id) : null;
  if (created.status !== 200 || invoiceId === null) throw new PaymentProviderError("charge_top_up", created.status);
  const path = `/v1/invoices/${encodeURIComponent(invoiceId)}`;
  const item = await call(options, "charge_top_up", {
    method: "POST",
    path: "/v1/invoiceitems",
    form: [
      ["customer", input.customerId],
      ["invoice", invoiceId],
      ["amount", String(input.amountUsdCents)],
      ["currency", "usd"],
      ["description", description],
    ],
    idempotencyKey: `${input.idempotencyKey}:item`,
  });
  if (item.status !== 200) throw new PaymentProviderError("charge_top_up", item.status);
  const finalized = await call(options, "charge_top_up", {
    method: "POST",
    path: `${path}/finalize`,
    idempotencyKey: `${input.idempotencyKey}:finalize`,
  });
  if (finalized.status !== 200) throw new PaymentProviderError("charge_top_up", finalized.status);
  // ADR-0161: nor pays one: the operator may have settled the charge meanwhile.
  if (!input.onTime()) return { outcome: "expired" };
  const paid = await call(options, "charge_top_up", {
    method: "POST",
    path: `${path}/pay`,
    form: [["off_session", "true"]],
    idempotencyKey: `${input.idempotencyKey}:pay`,
  });
  // 402: the card was declined or needs the customer. The open invoice could still be paid later (in the portal), so it
  // is voided first: only a voided invoice is Stripe's final word that this charge charges nothing (ADR-0161).
  if (paid.status === 402) {
    const voided = await call(options, "charge_top_up", {
      method: "POST",
      path: `${path}/void`,
      idempotencyKey: `${input.idempotencyKey}:void`,
    });
    if (voided.status !== 200 || !isObject(voided.body) || voided.body.status !== "void") {
      throw new PaymentProviderError("charge_top_up", voided.status);
    }
    return { outcome: "declined", invoiceId };
  }
  if (paid.status !== 200 || !isObject(paid.body) || paid.body.status !== "paid") {
    throw new PaymentProviderError("charge_top_up", paid.status);
  }
  return { outcome: "paid", invoiceId };
}

/**
 * ADR-0161: only the charge of the automatic top-up, for the run worker's sweep: it needs the secret key, not the
 * webhooks' secret nor the plans' prices.
 */
export function createStripeTopUpCharges(options: StripeOptions): Pick<PaymentProvider, "chargeTopUp"> {
  return { chargeTopUp: (input) => chargeSavedCard(options, input) };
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

    async startTopUpCheckout({ customerId, workspaceRef, credits, amountUsdCents, successUrl, cancelUrl }) {
      // ADR-0161: a one-time payment whose invoice names the pack, so the paid invoice is what grants it.
      const { status, body } = await call(options, "start_checkout", {
        method: "POST",
        path: "/v1/checkout/sessions",
        form: [
          ["mode", "payment"],
          ["customer", customerId],
          ["line_items[0][price_data][currency]", "usd"],
          ["line_items[0][price_data][unit_amount]", String(amountUsdCents)],
          ["line_items[0][price_data][product_data][name]", `Agora (test) top-up, ${credits} credits`],
          ["line_items[0][quantity]", "1"],
          ["invoice_creation[enabled]", "true"],
          [`invoice_creation[invoice_data][metadata][${TOP_UP_CREDITS}]`, String(credits)],
          ["invoice_creation[invoice_data][metadata][workspace_id]", workspaceRef],
          ["client_reference_id", workspaceRef],
          ["success_url", successUrl],
          ["cancel_url", cancelUrl],
        ],
      });
      const url = isObject(body) ? text(body.url) : null;
      if (status !== 200 || url === null) throw new PaymentProviderError("start_checkout", status);
      return { url };
    },

    chargeTopUp: (input) => chargeSavedCard(options, input),

    async findTopUpInvoice({ customerId, chargeId }) {
      // ADR-0161: the operator's question, by the charge's reference in the invoice's metadata. Stripe's search lags by
      // up to a minute; the caller settles a charge with no invoice only once its last try is an hour old.
      const { status, body } = await call(options, "find_invoice", {
        method: "GET",
        path: "/v1/invoices/search",
        form: [["query", `customer:'${customerId}' AND metadata['${TOP_UP_CHARGE}']:'${chargeId}'`]],
      });
      const list = isObject(body) && Array.isArray(body.data) ? body.data.filter(isObject) : null;
      if (status !== 200 || list === null) throw new PaymentProviderError("find_invoice", status);
      const [invoice] = list;
      const invoiceId = invoice ? text(invoice.id) : null;
      if (!invoice || invoiceId === null) return null;
      const state =
        invoice.status === "paid"
          ? "paid"
          : invoice.status === "void"
            ? "void"
            : invoice.status === "draft"
              ? "draft"
              : "open";
      return { invoiceId, state };
    },

    async deleteTopUpDraft({ invoiceId }) {
      // Stripe deletes only a draft; a draft already deleted answers 404, which is the same outcome.
      const { status, body } = await call(options, "charge_top_up", {
        method: "DELETE",
        path: `/v1/invoices/${encodeURIComponent(invoiceId)}`,
      });
      const deleted = status === 404 || (status === 200 && isObject(body) && body.deleted === true);
      if (!deleted) throw new PaymentProviderError("charge_top_up", status);
    },

    async voidTopUpInvoice({ invoiceId, idempotencyKey }) {
      const { status, body } = await call(options, "charge_top_up", {
        method: "POST",
        path: `/v1/invoices/${encodeURIComponent(invoiceId)}/void`,
        idempotencyKey,
      });
      if (status !== 200 || !isObject(body) || body.status !== "void") {
        throw new PaymentProviderError("charge_top_up", status);
      }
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

    async openPortal({ customerId, returnUrl }) {
      const { status, body } = await call(options, "open_portal", {
        method: "POST",
        path: "/v1/billing_portal/sessions",
        form: [
          ["customer", customerId],
          ["return_url", returnUrl],
        ],
      });
      const url = isObject(body) ? text(body.url) : null;
      if (status !== 200 || url === null) throw new PaymentProviderError("open_portal", status);
      return { url };
    },

    async findLiveSubscription(customerId) {
      const { status, body } = await call(options, "find_subscription", {
        method: "GET",
        path: "/v1/subscriptions",
        form: [
          ["customer", customerId],
          ["status", "all"],
          ["limit", "10"],
        ],
      });
      const list = isObject(body) && Array.isArray(body.data) ? body.data : null;
      if (status !== 200 || list === null) throw new PaymentProviderError("find_subscription", status);
      const live = list.map((sub) => readSubscription(options.prices, sub)).find((sub) => sub?.live);
      if (!live) return null;
      const { itemId: _, ...subscription } = live;
      return subscription;
    },

    async findSubscription(subscriptionId) {
      const found = await subscriptionOf(subscriptionId);
      if (found === null) return null;
      const { itemId: _, ...subscription } = found;
      return subscription;
    },

    async changeSubscriptionPlan({ subscriptionId, plan, when, idempotencyKey }) {
      const subscription = await subscriptionOf(subscriptionId);
      if (subscription === null || subscription.itemId === null) throw new PaymentProviderError("change_plan", 404);
      const { status } = await call(options, "change_plan", {
        method: "POST",
        path: `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`,
        form: [["items[0][id]", subscription.itemId], ["items[0][price]", options.prices[plan]], ...proration(when)],
        idempotencyKey,
      });
      if (status !== 200) throw new PaymentProviderError("change_plan", status);
    },
  };

  async function subscriptionOf(subscriptionId: string) {
    const { status, body } = await call(options, "find_subscription", {
      method: "GET",
      path: `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`,
    });
    if (status === 404) return null;
    const subscription = status === 200 ? readSubscription(options.prices, body) : null;
    if (subscription === null) throw new PaymentProviderError("find_subscription", status);
    return subscription;
  }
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
