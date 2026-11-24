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
    plan: "scale",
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
