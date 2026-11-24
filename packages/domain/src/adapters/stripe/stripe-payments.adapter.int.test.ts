import { createHmac } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import { afterEach, expect, it } from "vitest";
import { PaymentProviderError } from "../../ports/payment-provider.ts";
import { createStripePayments, ensureStripePlanPrices, STRIPE_API_VERSION } from "./stripe-payments.ts";

// ADR-0150: our translation to Stripe's REST API, with Stripe faked at the network edge.

const SECRET_KEY = "stripe-key-never-real";
const WEBHOOK_SECRET = "webhook-secret-never-real";
const NOW = new Date("2027-01-10T09:00:00.000Z");
const prices = { starter: "price_starter", growth: "price_growth", scale: "price_scale" };

type Received = { method: string; url: string; headers: IncomingHttpHeaders; form: Record<string, string> };
type Reply = { status: number; body: unknown };

/** Stripe faked at the network edge: answers each request in turn from `replies`, and keeps what it received. */
async function fakeStripe(...replies: Reply[]) {
  const received: Received[] = [];
  const server = createServer((req, res: ServerResponse) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      received.push({
        method: req.method ?? "",
        url: req.url ?? "",
        headers: req.headers,
        form: Object.fromEntries(new URLSearchParams(raw)),
      });
      const reply = replies.shift() ?? { status: 500, body: { error: { message: "unscripted" } } };
      res.writeHead(reply.status, { "content-type": "application/json" });
      res.end(JSON.stringify(reply.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the fake Stripe is not listening on a port");
  return { baseUrl: `http://127.0.0.1:${address.port}`, received };
}

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

const stripe = (baseUrl: string) =>
  createStripePayments({ secretKey: SECRET_KEY, webhookSecret: WEBHOOK_SECRET, prices, now: () => NOW, baseUrl });

/** The `Stripe-Signature` header Stripe would send for `body` at `at`, signed with `secret`. */
function signature(body: string, at = NOW, secret = WEBHOOK_SECRET) {
  const t = Math.floor(at.getTime() / 1000);
  return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
}

const event = (type: string, object: Record<string, unknown>) =>
  JSON.stringify({ id: "evt_1", object: "event", type, data: { object } });

// fails if: the customer is created without the key, the fixed API version or the idempotency key, or carries
// anything of a person
it("creates the customer with the workspace's public id only, the fixed version and the idempotency key", async () => {
  const api = await fakeStripe({ status: 200, body: { id: "cus_1", object: "customer" } });

  expect(
    await stripe(api.baseUrl).createCustomer({ workspaceRef: "workspace_abc", idempotencyKey: "customer:ws" }),
  ).toEqual({ customerId: "cus_1" });

  expect(api.received).toEqual([
    {
      method: "POST",
      url: "/v1/customers",
      headers: expect.objectContaining({
        authorization: "Bearer stripe-key-never-real",
        "stripe-version": STRIPE_API_VERSION,
        "idempotency-key": "customer:ws",
        "content-type": "application/x-www-form-urlencoded",
      }),
      form: { description: "Agora workspace_abc", "metadata[workspace_id]": "workspace_abc" },
    },
  ]);
});

// fails if: the checkout is not a monthly subscription of the plan's configured price, or the page's address is lost
it("opens a subscription checkout of the plan's price and returns its page", async () => {
  const api = await fakeStripe({ status: 200, body: { id: "cs_1", url: "https://checkout.stripe.test/c/cs_1" } });

  const opened = await stripe(api.baseUrl).startCheckout({
    customerId: "cus_1",
    plan: "growth",
    workspaceRef: "workspace_abc",
    successUrl: "http://web.test/ok",
    cancelUrl: "http://web.test/cancel",
  });

  expect(opened).toEqual({ url: "https://checkout.stripe.test/c/cs_1" });
  expect(api.received[0]?.form).toEqual({
    mode: "subscription",
    customer: "cus_1",
    "line_items[0][price]": "price_growth",
    "line_items[0][quantity]": "1",
    client_reference_id: "workspace_abc",
    "subscription_data[metadata][workspace_id]": "workspace_abc",
    success_url: "http://web.test/ok",
    cancel_url: "http://web.test/cancel",
  });
});

// fails if: a refusal by Stripe reads as a success, or Stripe's message (which can quote what was sent) is ours
it("a refusal by Stripe is an error naming only the operation and the status", async () => {
  const api = await fakeStripe({ status: 400, body: { error: { message: "No such customer: 'cus_secret'" } } });

  const failed = stripe(api.baseUrl).startCheckout({
    customerId: "cus_secret",
    plan: "starter",
    workspaceRef: "workspace_abc",
    successUrl: "http://web.test/ok",
    cancelUrl: "http://web.test/cancel",
  });

  await expect(failed).rejects.toThrow(new PaymentProviderError("start_checkout", 400));
  await expect(failed).rejects.toThrow("The payment provider failed to start checkout (status 400)");
});

// fails if: a checkout completed or an invoice paid is not translated to its invoice, or another event is not ignored
it("translates a signed checkout, a signed invoice and any other event", async () => {
  const provider = stripe("http://127.0.0.1:9");
  const checkout = event("checkout.session.completed", { id: "cs_1", object: "checkout.session", invoice: "in_1" });
  const invoice = event("invoice.paid", { id: "in_2", object: "invoice" });
  const other = event("customer.created", { id: "cus_1", object: "customer", email: "ada@acme.test" });

  expect(await provider.readWebhook(checkout, { signature: signature(checkout) })).toEqual({
    kind: "checkout_completed",
    eventId: "evt_1",
    invoiceId: "in_1",
  });
  expect(await provider.readWebhook(invoice, { signature: signature(invoice) })).toEqual({
    kind: "invoice_paid",
    eventId: "evt_1",
    invoiceId: "in_2",
  });
  expect(await provider.readWebhook(other, { signature: signature(other) })).toEqual({
    kind: "ignored",
    eventId: "evt_1",
    type: "customer.created",
  });
});

// fails if: a failed payment or a deleted subscription is not translated to what it names (ADR-0152)
it("translates a failed payment and a deleted subscription", async () => {
  const provider = stripe("http://127.0.0.1:9");
  const failed = event("invoice.payment_failed", { id: "in_3", object: "invoice" });
  const deleted = event("customer.subscription.deleted", { id: "sub_1", object: "subscription" });

  expect(await provider.readWebhook(failed, { signature: signature(failed) })).toEqual({
    kind: "payment_failed",
    eventId: "evt_1",
    invoiceId: "in_3",
  });
  expect(await provider.readWebhook(deleted, { signature: signature(deleted) })).toEqual({
    kind: "subscription_ended",
    eventId: "evt_1",
    subscriptionId: "sub_1",
  });
});

// fails if: a webhook without a signature, with another secret's, older than five minutes or with a changed body is
// read
it("refuses a webhook without a valid, recent signature of the exact body", async () => {
  const provider = stripe("http://127.0.0.1:9");
  const body = event("invoice.paid", { id: "in_2", object: "invoice" });

  expect(await provider.readWebhook(body, { signature: null })).toBeNull();
  expect(await provider.readWebhook(body, { signature: "garbage" })).toBeNull();
  expect(await provider.readWebhook(body, { signature: signature(body, NOW, "another-secret") })).toBeNull();
  const old = new Date(NOW.getTime() - 301_000);
  expect(await provider.readWebhook(body, { signature: signature(body, old) })).toBeNull();
  expect(await provider.readWebhook(`${body} `, { signature: signature(body) })).toBeNull();
  expect(await provider.readWebhook(body, { signature: signature(body, new Date(NOW.getTime() - 299_000)) })).toEqual({
    kind: "invoice_paid",
    eventId: "evt_1",
    invoiceId: "in_2",
  });
});

const invoiceBody = (price: string, status = "paid") => ({
  id: "in_1",
  object: "invoice",
  customer: "cus_1",
  status,
  period_start: 1_780_000_000,
  period_end: 1_780_000_000,
  lines: {
    data: [
      {
        period: { start: 1_799_571_540, end: 1_802_249_940 },
        pricing: { type: "price_details", price_details: { price, product: "prod_1" } },
      },
    ],
  },
});

// fails if: the invoice's plan, status or the subscription line's period is read wrong, or a price not ours is a plan
it("reads an invoice's plan from its line's price and its cycle from the line's period", async () => {
  const api = await fakeStripe(
    { status: 200, body: invoiceBody("price_scale") },
    { status: 200, body: invoiceBody("price_someone_else", "open") },
    { status: 404, body: { error: { type: "invalid_request_error" } } },
  );
  const provider = stripe(api.baseUrl);

  expect(await provider.findInvoice("in_1")).toEqual({
    invoiceId: "in_1",
    customerId: "cus_1",
    paid: true,
    reason: "cycle",
    plan: "scale",
    fromPlan: null,
    periodStart: new Date("2027-01-10T08:59:00.000Z"),
    periodEnd: new Date("2027-02-10T08:59:00.000Z"),
  });
  expect(await provider.findInvoice("in_1")).toMatchObject({ paid: false, plan: null });
  expect(await provider.findInvoice("in_missing")).toBeNull();
  expect(api.received.map((request) => [request.method, request.url, request.headers["stripe-version"]])).toEqual([
    ["GET", "/v1/invoices/in_1", STRIPE_API_VERSION],
    ["GET", "/v1/invoices/in_1", STRIPE_API_VERSION],
    ["GET", "/v1/invoices/in_missing", STRIPE_API_VERSION],
  ]);
});

// fails if: the operator's command creates a price that exists, changes one with another amount, or creates one
// without its lookup key, the "(test)" name or the monthly amount
it("finds each plan's price by its lookup key, creates the missing one and reports one that differs", async () => {
  const api = await fakeStripe(
    {
      status: 200,
      body: { data: [{ id: "price_s", unit_amount: 1_234, currency: "usd", recurring: { interval: "month" } }] },
    },
    { status: 200, body: { data: [] } },
    { status: 200, body: { id: "price_g" } },
    {
      status: 200,
      body: { data: [{ id: "price_old", unit_amount: 9_000, currency: "usd", recurring: { interval: "month" } }] },
    },
  );

  const ensured = await ensureStripePlanPrices({ secretKey: SECRET_KEY, baseUrl: api.baseUrl }, [
    { plan: "starter", name: "Agora (test) Starter", monthlyUsdCents: 1_234 },
    { plan: "growth", name: "Agora (test) Growth", monthlyUsdCents: 5_678 },
    { plan: "scale", name: "Agora (test) Scale", monthlyUsdCents: 9_999 },
  ]);

  expect(ensured).toEqual([
    { plan: "starter", priceId: "price_s", outcome: "found" },
    { plan: "growth", priceId: "price_g", outcome: "created" },
    { plan: "scale", priceId: "price_old", outcome: "differs" },
  ]);
  expect(api.received.map((request) => [request.method, decodeURIComponent(request.url)])).toEqual([
    ["GET", "/v1/prices?lookup_keys[]=agora_test_starter_monthly&active=true"],
    ["GET", "/v1/prices?lookup_keys[]=agora_test_growth_monthly&active=true"],
    ["POST", "/v1/prices"],
    ["GET", "/v1/prices?lookup_keys[]=agora_test_scale_monthly&active=true"],
  ]);
  expect(api.received[2]?.form).toEqual({
    "product_data[name]": "Agora (test) Growth",
    unit_amount: "5678",
    currency: "usd",
    "recurring[interval]": "month",
    lookup_key: "agora_test_growth_monthly",
  });
});

// fails if: a proration's plan is read from the credited line of the old plan, the plan it changed from is not the
// credited one, or its period does not start at the change (ADR-0152)
it("reads a proration's plan from its charged line, with the period from the change", async () => {
  const proration = {
    ...invoiceBody("price_starter"),
    billing_reason: "subscription_update",
    lines: {
      data: [
        {
          amount: -4_838,
          period: { start: 1_800_900_000, end: 1_802_249_940 },
          pricing: { type: "price_details", price_details: { price: "price_starter", product: "prod_1" } },
        },
        {
          amount: 16_935,
          period: { start: 1_800_900_000, end: 1_802_249_940 },
          pricing: { type: "price_details", price_details: { price: "price_growth", product: "prod_2" } },
        },
      ],
    },
  };
  const api = await fakeStripe({ status: 200, body: proration });

  expect(await stripe(api.baseUrl).findInvoice("in_1")).toEqual({
    invoiceId: "in_1",
    customerId: "cus_1",
    paid: true,
    reason: "plan_change",
    plan: "growth",
    fromPlan: "starter",
    periodStart: new Date(1_800_900_000 * 1000),
    periodEnd: new Date("2027-02-10T08:59:00.000Z"),
  });
});

const subscriptionBody = (status: string, endedAt: number | null = null) => ({
  id: "sub_1",
  object: "subscription",
  customer: "cus_1",
  status,
  ended_at: endedAt,
  items: { data: [{ id: "si_1", price: { id: "price_starter" } }] },
});

// fails if: the portal is not opened for the customer with the way back, or its page is lost (ADR-0152)
it("opens the portal of the customer with the way back", async () => {
  const api = await fakeStripe({ status: 200, body: { id: "bps_1", url: "https://billing.stripe.test/p/bps_1" } });

  expect(
    await stripe(api.baseUrl).openPortal({ customerId: "cus_1", returnUrl: "http://web.test/manage/usage" }),
  ).toEqual({ url: "https://billing.stripe.test/p/bps_1" });
  expect(api.received.map(({ method, url, form }) => [method, url, form])).toEqual([
    ["POST", "/v1/billing_portal/sessions", { customer: "cus_1", return_url: "http://web.test/manage/usage" }],
  ]);
});

// fails if: an ended subscription is taken for the live one, or the subscription's plan or end is read wrong
it("finds the customer's live subscription and reads one that ended", async () => {
  const api = await fakeStripe(
    { status: 200, body: { data: [subscriptionBody("canceled", 1_799_571_540), subscriptionBody("past_due")] } },
    { status: 200, body: subscriptionBody("canceled", 1_799_571_540) },
    { status: 404, body: { error: { type: "invalid_request_error" } } },
  );
  const provider = stripe(api.baseUrl);

  expect(await provider.findLiveSubscription("cus_1")).toEqual({
    subscriptionId: "sub_1",
    customerId: "cus_1",
    plan: "starter",
    live: true,
    endedAt: null,
  });
  expect(await provider.findSubscription("sub_1")).toEqual({
    subscriptionId: "sub_1",
    customerId: "cus_1",
    plan: "starter",
    live: false,
    endedAt: new Date("2027-01-10T08:59:00.000Z"),
  });
  expect(await provider.findSubscription("sub_missing")).toBeNull();
  expect(api.received.map(({ method, url }) => [method, url])).toEqual([
    ["GET", "/v1/subscriptions?customer=cus_1&status=all&limit=10"],
    ["GET", "/v1/subscriptions/sub_1"],
    ["GET", "/v1/subscriptions/sub_missing"],
  ]);
});

// fails if: an upgrade is not prorated at once and only if paid, or a downgrade is prorated, or the item or the
// idempotency key is not the one asked (ADR-0152)
it("an upgrade is prorated at once if paid, a downgrade changes the price without proration", async () => {
  const api = await fakeStripe(
    { status: 200, body: subscriptionBody("active") },
    { status: 200, body: subscriptionBody("active") },
    { status: 200, body: subscriptionBody("active") },
    { status: 200, body: subscriptionBody("active") },
  );
  const provider = stripe(api.baseUrl);

  await provider.changeSubscriptionPlan({ subscriptionId: "sub_1", plan: "growth", when: "now", idempotencyKey: "k1" });
  await provider.changeSubscriptionPlan({
    subscriptionId: "sub_1",
    plan: "starter",
    when: "period_end",
    idempotencyKey: "k2",
  });

  const posts = api.received.filter((request) => request.method === "POST");
  expect(posts.map(({ url, form, headers }) => [url, form, headers["idempotency-key"]])).toEqual([
    [
      "/v1/subscriptions/sub_1",
      {
        "items[0][id]": "si_1",
        "items[0][price]": "price_growth",
        proration_behavior: "always_invoice",
        payment_behavior: "pending_if_incomplete",
      },
      "k1",
    ],
    [
      "/v1/subscriptions/sub_1",
      { "items[0][id]": "si_1", "items[0][price]": "price_starter", proration_behavior: "none" },
      "k2",
    ],
  ]);
});

// ADR-0161: top-ups.

const charge = {
  customerId: "cus_1",
  workspaceRef: "workspace_abc",
  chargeId: "2027-01:2",
  credits: 2_500,
  amountUsdCents: 2_187,
  idempotencyKey: "auto_top_up:workspace_abc:2027-01:2",
  onTime: () => true,
};

// fails if: the pack's checkout is not a one-time payment of its price whose invoice names the pack's credits (what
// grants it), or the page's address is lost
it("opens a one-time checkout of the pack whose invoice names its credits", async () => {
  const api = await fakeStripe({ status: 200, body: { id: "cs_2", url: "https://checkout.stripe.test/c/cs_2" } });

  const opened = await stripe(api.baseUrl).startTopUpCheckout({
    customerId: "cus_1",
    workspaceRef: "workspace_abc",
    credits: 10_000,
    amountUsdCents: 8_750,
    successUrl: "http://web.test/ok",
    cancelUrl: "http://web.test/cancel",
  });

  expect(opened).toEqual({ url: "https://checkout.stripe.test/c/cs_2" });
  expect(api.received.map((r) => [r.method, r.url, r.form])).toEqual([
    [
      "POST",
      "/v1/checkout/sessions",
      {
        mode: "payment",
        customer: "cus_1",
        "line_items[0][price_data][currency]": "usd",
        "line_items[0][price_data][unit_amount]": "8750",
        "line_items[0][price_data][product_data][name]": "Agora (test) top-up, 10000 credits",
        "line_items[0][quantity]": "1",
        "invoice_creation[enabled]": "true",
        "invoice_creation[invoice_data][metadata][agora_top_up_credits]": "10000",
        "invoice_creation[invoice_data][metadata][workspace_id]": "workspace_abc",
        client_reference_id: "workspace_abc",
        success_url: "http://web.test/ok",
        cancel_url: "http://web.test/cancel",
      },
    ],
  ]);
});

// fails if: the automatic top-up charges anything but the saved card, off session, with an invoice naming the pack
// and the charge, or any step goes without its own key derived from the charge's (a retry would charge twice)
it("charges the saved card with an invoice of the pack, each step under a key of the charge", async () => {
  const api = await fakeStripe(
    { status: 200, body: { id: "cus_1", invoice_settings: { default_payment_method: null } } },
    { status: 200, body: { data: [{ id: "sub_1", default_payment_method: "pm_card" }] } },
    { status: 200, body: { id: "in_7", status: "draft" } },
    { status: 200, body: { id: "ii_1" } },
    { status: 200, body: { id: "in_7", status: "open" } },
    { status: 200, body: { id: "in_7", status: "paid" } },
  );

  expect(await stripe(api.baseUrl).chargeTopUp(charge)).toEqual({ outcome: "paid", invoiceId: "in_7" });

  const description = "Agora (test) automatic top-up, 2500 credits";
  expect(api.received.map((r) => [r.method, r.url, r.headers["idempotency-key"], r.form])).toEqual([
    ["GET", "/v1/customers/cus_1", undefined, {}],
    ["GET", "/v1/subscriptions?customer=cus_1&status=active&limit=1", undefined, {}],
    [
      "POST",
      "/v1/invoices",
      "auto_top_up:workspace_abc:2027-01:2:invoice",
      {
        customer: "cus_1",
        collection_method: "charge_automatically",
        auto_advance: "false",
        pending_invoice_items_behavior: "exclude",
        default_payment_method: "pm_card",
        description,
        "metadata[agora_top_up_credits]": "2500",
        "metadata[agora_top_up_charge]": "2027-01:2",
        "metadata[workspace_id]": "workspace_abc",
      },
    ],
    [
      "POST",
      "/v1/invoiceitems",
      "auto_top_up:workspace_abc:2027-01:2:item",
      { customer: "cus_1", invoice: "in_7", amount: "2187", currency: "usd", description },
    ],
    ["POST", "/v1/invoices/in_7/finalize", "auto_top_up:workspace_abc:2027-01:2:finalize", {}],
    ["POST", "/v1/invoices/in_7/pay", "auto_top_up:workspace_abc:2027-01:2:pay", { off_session: "true" }],
  ]);
});

// fails if: a declined card is taken for a payment, its open invoice is left payable (it could be paid later, past the
// monthly limit), a void that did not happen is taken for a decline, or a customer without a saved card is charged
it("voids a declined charge's invoice before telling it declined, and tells a customer without a card apart", async () => {
  const declineReplies = () => [
    { status: 200, body: { id: "cus_1", invoice_settings: { default_payment_method: { id: "pm_own" } } } },
    { status: 200, body: { id: "in_8" } },
    { status: 200, body: { id: "ii_2" } },
    { status: 200, body: { id: "in_8", status: "open" } },
    { status: 402, body: { error: { code: "card_declined" } } },
  ];
  const declined = await fakeStripe(...declineReplies(), { status: 200, body: { id: "in_8", status: "void" } });
  const notVoided = await fakeStripe(...declineReplies(), { status: 500, body: { error: { message: "down" } } });
  const none = await fakeStripe(
    { status: 200, body: { id: "cus_1", invoice_settings: {} } },
    { status: 200, body: { data: [] } },
  );

  expect(await stripe(declined.baseUrl).chargeTopUp(charge)).toEqual({ outcome: "declined", invoiceId: "in_8" });
  expect(declined.received[1]?.form.default_payment_method).toBe("pm_own");
  expect(declined.received.slice(-1).map((r) => [r.url, r.headers["idempotency-key"]])).toEqual([
    ["/v1/invoices/in_8/void", "auto_top_up:workspace_abc:2027-01:2:void"],
  ]);
  await expect(stripe(notVoided.baseUrl).chargeTopUp(charge)).rejects.toBeInstanceOf(PaymentProviderError);
  expect(await stripe(none.baseUrl).chargeTopUp(charge)).toEqual({ outcome: "no_payment_method" });
  expect(none.received).toHaveLength(2);
});

// fails if: a top-up invoice is not read as one, with its credits and its charge, or Stripe down is taken for an
// answer
it("reads a top-up invoice's credits and charge, and fails loudly when Stripe is down", async () => {
  const api = await fakeStripe(
    {
      status: 200,
      body: {
        id: "in_7",
        customer: "cus_1",
        status: "paid",
        billing_reason: "manual",
        period_start: 1_799_000_000,
        period_end: 1_799_000_000,
        metadata: { agora_top_up_credits: "2500", agora_top_up_charge: "2027-01:2" },
        lines: { data: [] },
      },
    },
    { status: 500, body: { error: { message: "down" } } },
  );

  expect(await stripe(api.baseUrl).findInvoice("in_7")).toEqual({
    invoiceId: "in_7",
    customerId: "cus_1",
    paid: true,
    reason: "top_up",
    plan: null,
    fromPlan: null,
    periodStart: new Date(1_799_000_000_000),
    periodEnd: new Date(1_799_000_000_000),
    topUpCredits: 2_500,
    topUpChargeId: "2027-01:2",
  });
  await expect(stripe(api.baseUrl).chargeTopUp(charge)).rejects.toBeInstanceOf(PaymentProviderError);
});

// fails if: the operator's question for a charge's invoice is not by its customer and reference, a paid, void or open
// invoice is told as another, or none is taken for an error
it("finds a charge's invoice by its reference and tells paid, void and open apart", async () => {
  const invoice = (status: string) => ({ status: 200, body: { data: [{ id: "in_9", status }] } });
  const api = await fakeStripe(
    invoice("paid"),
    invoice("void"),
    invoice("open"),
    invoice("uncollectible"),
    invoice("draft"),
    { status: 200, body: { data: [] } },
  );
  const find = () => stripe(api.baseUrl).findTopUpInvoice({ customerId: "cus_1", chargeId: "2027-01:2" });

  const found = [await find(), await find(), await find(), await find(), await find(), await find()];

  expect(found).toEqual([
    { invoiceId: "in_9", state: "paid" },
    { invoiceId: "in_9", state: "void" },
    { invoiceId: "in_9", state: "open" },
    { invoiceId: "in_9", state: "open" },
    { invoiceId: "in_9", state: "draft" },
    null,
  ]);
  expect(api.received[0]?.url).toBe(
    `/v1/invoices/search?${new URLSearchParams([["query", "customer:'cus_1' AND metadata['agora_top_up_charge']:'2027-01:2'"]])}`,
  );
});

// fails if: a void the provider did not confirm is taken as done, or goes without the key
it("voids an invoice under the key, and fails when the provider does not confirm the void", async () => {
  const api = await fakeStripe(
    { status: 200, body: { id: "in_9", status: "void" } },
    { status: 400, body: { error: { message: "paid" } } },
  );
  const voidIt = () => stripe(api.baseUrl).voidTopUpInvoice({ invoiceId: "in_9", idempotencyKey: "k:void" });

  await voidIt();
  await expect(voidIt()).rejects.toBeInstanceOf(PaymentProviderError);
  expect(api.received[0]?.url).toBe("/v1/invoices/in_9/void");
  expect(api.received[0]?.headers["idempotency-key"]).toBe("k:void");
});

// fails if: a try past its deadline creates an invoice, or pays one it finalized before the deadline passed (ADR-0161:
// the operator may have settled the charge meanwhile)
it("a try past its deadline creates no invoice, and one that passes it before paying does not pay", async () => {
  const lateFromStart = await fakeStripe({
    status: 200,
    body: { id: "cus_1", invoice_settings: { default_payment_method: "pm_card" } },
  });
  const lateBeforePay = await fakeStripe(
    { status: 200, body: { id: "cus_1", invoice_settings: { default_payment_method: "pm_card" } } },
    { status: 200, body: { id: "in_7", status: "draft" } },
    { status: 200, body: { id: "ii_1" } },
    { status: 200, body: { id: "in_7", status: "open" } },
  );
  let checks = 0;

  const fromStart = await stripe(lateFromStart.baseUrl).chargeTopUp({ ...charge, onTime: () => false });
  const beforePay = await stripe(lateBeforePay.baseUrl).chargeTopUp({ ...charge, onTime: () => ++checks === 1 });

  expect([fromStart, beforePay]).toEqual([{ outcome: "expired" }, { outcome: "expired" }]);
  expect(lateFromStart.received.map((r) => r.url)).toEqual(["/v1/customers/cus_1"]);
  expect(lateBeforePay.received.map((r) => r.url)).toEqual([
    "/v1/customers/cus_1",
    "/v1/invoices",
    "/v1/invoiceitems",
    "/v1/invoices/in_7/finalize",
  ]);
});

// fails if: a draft is not deleted, a delete the provider refused is taken as done, or a draft already gone fails
it("deletes a draft invoice, takes one already gone as deleted, and fails when the provider refuses", async () => {
  const api = await fakeStripe(
    { status: 200, body: { id: "in_9", deleted: true } },
    { status: 404, body: { error: { message: "No such invoice" } } },
    { status: 400, body: { error: { message: "only drafts" } } },
  );
  const remove = () => stripe(api.baseUrl).deleteTopUpDraft({ invoiceId: "in_9" });

  await remove();
  await remove();
  await expect(remove()).rejects.toBeInstanceOf(PaymentProviderError);
  expect(api.received.map((r) => [r.method, r.url])).toEqual([
    ["DELETE", "/v1/invoices/in_9"],
    ["DELETE", "/v1/invoices/in_9"],
    ["DELETE", "/v1/invoices/in_9"],
  ]);
});
