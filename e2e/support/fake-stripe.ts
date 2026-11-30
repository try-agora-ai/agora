import { createHmac } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

// #1412 (ADR-0172): Stripe faked at the network edge for the end-to-end run, in the formats our adapter reads
// (packages/domain/src/adapters/stripe/stripe-payments.ts). A checkout is a page with "Pay" and "Cancel": paying makes
// the subscription and its paid invoice and sends the browser back, but the webhook waits until the spec delivers it,
// so the journey sees the return before the confirmation. No real Stripe is ever called.

/** The prices the API is configured with, one per paid plan. */
export const FAKE_STRIPE_PRICES = {
  starter: "price_e2e_starter",
  growth: "price_e2e_growth",
  scale: "price_e2e_scale",
};

type Session = { customer: string; price: string; successUrl: string; cancelUrl: string };
type Subscription = {
  id: string;
  customer: string;
  status: "active";
  items: { data: Array<{ id: string; price: { id: string } }> };
};

const DAY = 24 * 60 * 60;

export class FakeStripe {
  readonly #webhookSecret: string;
  readonly #sessions = new Map<string, Session>();
  readonly #subscriptions: Subscription[] = [];
  readonly #invoices = new Map<string, Record<string, unknown>>();
  /** Events waiting for the spec to deliver them, as Stripe's would arrive late. */
  readonly #pending: string[] = [];
  #ids = 0;
  #url = "";
  #webhookUrl: string | null = null;
  readonly #server = createServer((request, response) => {
    this.#answer(request, response).catch(() => response.destroy());
  });

  constructor(webhookSecret: string) {
    this.#webhookSecret = webhookSecret;
  }

  get url(): string {
    return this.#url;
  }

  /** Where the spec delivers the waiting webhooks: `POST` answers with the API's statuses. */
  get controlUrl(): string {
    return `${this.#url}/control/deliver`;
  }

  /** The API's webhook address, known once it listens. */
  deliverTo(url: string): void {
    this.#webhookUrl = url;
  }

  async start(): Promise<this> {
    this.#server.listen(0, "127.0.0.1");
    await once(this.#server, "listening");
    const address = this.#server.address();
    if (address === null || typeof address === "string") throw new Error("FakeStripe: not listening on a TCP port");
    this.#url = `http://127.0.0.1:${address.port}`;
    return this;
  }

  async close(): Promise<void> {
    this.#server.closeAllConnections();
    this.#server.close();
    await once(this.#server, "close");
  }

  #id(prefix: string): string {
    this.#ids += 1;
    return `${prefix}_e2e_${this.#ids}`;
  }

  async #answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", this.#url);
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const form = new URLSearchParams(raw);
    const json = (status: number, body: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    const go = (location: string) => {
      response.writeHead(303, { location });
      response.end();
    };
    const path = url.pathname;
    const checkout = /^\/checkout\/([\w-]+)(\/pay|\/cancel)?$/.exec(path);

    if (request.method === "POST" && path === "/v1/customers")
      return json(200, { id: this.#id("cus"), object: "customer" });
    if (request.method === "POST" && path === "/v1/checkout/sessions") {
      const id = this.#id("cs");
      this.#sessions.set(id, {
        customer: form.get("customer") ?? "",
        price: form.get("line_items[0][price]") ?? "",
        successUrl: form.get("success_url") ?? "",
        cancelUrl: form.get("cancel_url") ?? "",
      });
      return json(200, { id, object: "checkout.session", url: `${this.#url}/checkout/${id}` });
    }
    if (request.method === "GET" && path === "/v1/subscriptions") {
      const customer = url.searchParams.get("customer");
      return json(200, { object: "list", data: this.#subscriptions.filter((sub) => sub.customer === customer) });
    }
    const invoice = /^\/v1\/invoices\/([\w-]+)$/.exec(path);
    if (request.method === "GET" && invoice) {
      const found = this.#invoices.get(invoice[1] ?? "");
      return found ? json(200, found) : json(404, { error: { message: "No such invoice" } });
    }
    if (request.method === "GET" && checkout) {
      const session = this.#sessions.get(checkout[1] ?? "");
      if (!session) return json(404, { error: { message: "No such checkout" } });
      if (checkout[2] === "/cancel") return go(session.cancelUrl);
      if (checkout[2] === "/pay") {
        this.#pay(session);
        return go(session.successUrl);
      }
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(
        `<!doctype html><title>Fake Stripe checkout</title><h1>Fake Stripe checkout</h1>` +
          `<a href="/checkout/${checkout[1]}/pay">Pay</a> <a href="/checkout/${checkout[1]}/cancel">Cancel</a>`,
      );
      return;
    }
    if (request.method === "POST" && path === "/control/deliver") return json(200, { statuses: await this.#deliver() });
    return json(404, { error: { message: `FakeStripe: unscripted ${request.method} ${path}` } });
  }

  /** The subscription and its first invoice, paid; its `invoice.paid` waits for the spec. */
  #pay(session: Session): void {
    const now = Math.floor(Date.now() / 1000);
    this.#subscriptions.push({
      id: this.#id("sub"),
      customer: session.customer,
      status: "active",
      items: { data: [{ id: this.#id("si"), price: { id: session.price } }] },
    });
    const invoiceId = this.#id("in");
    // As at Stripe, the period starts at the payment: after the Trial the workspace was born on.
    const period = { start: now, end: now + 30 * DAY };
    this.#invoices.set(invoiceId, {
      id: invoiceId,
      object: "invoice",
      customer: session.customer,
      status: "paid",
      billing_reason: "subscription_create",
      period_start: period.start,
      period_end: period.end,
      lines: { data: [{ amount: 1, period, pricing: { price_details: { price: session.price } } }] },
    });
    const event = { id: this.#id("evt"), object: "event", type: "invoice.paid", data: { object: { id: invoiceId } } };
    this.#pending.push(JSON.stringify(event));
  }

  /** Sends the waiting events to the API, signed as Stripe signs them. */
  async #deliver(): Promise<number[]> {
    if (this.#webhookUrl === null) throw new Error("FakeStripe: the API's webhook address is not known yet");
    const statuses: number[] = [];
    for (const body of this.#pending.splice(0)) {
      const t = Math.floor(Date.now() / 1000);
      const v1 = createHmac("sha256", this.#webhookSecret).update(`${t}.${body}`).digest("hex");
      const delivered = await fetch(this.#webhookUrl, {
        method: "POST",
        headers: { "content-type": "application/json", "stripe-signature": `t=${t},v1=${v1}` },
        body,
      });
      statuses.push(delivered.status);
    }
    return statuses;
  }
}
