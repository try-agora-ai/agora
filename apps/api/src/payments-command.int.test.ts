import { createServer } from "node:http";
import { afterEach, expect, it } from "vitest";
import { runPaymentsCommand, USAGE } from "./payments-command.ts";

// ADR-0150: the operator's command that creates or checks the paid plans' prices in Stripe's test mode, with Stripe
// faked at the network edge.

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

/** Stripe faked at the network edge: no price exists, and each one created gets the next id. */
async function emptyStripe() {
  const created: Array<Record<string, string>> = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      if (req.method === "GET") return res.end(JSON.stringify({ data: [] }));
      created.push(Object.fromEntries(new URLSearchParams(raw)));
      return res.end(JSON.stringify({ id: `price_${created.length}` }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the fake Stripe is not listening on a port");
  return { baseUrl: `http://127.0.0.1:${address.port}`, created };
}

// fails if: the prices are not the catalog's monthly prices under "Agora (test)" names, or the ids to configure are
// not printed
it("creates each paid plan's price from the catalog and prints the ids to configure", async () => {
  const stripe = await emptyStripe();

  const ran = await runPaymentsCommand({ secretKey: "key-never-real", baseUrl: stripe.baseUrl }, ["prices"]);

  expect(ran).toEqual({
    ok: true,
    output: [
      "starter: price_1 (created)",
      "growth: price_2 (created)",
      "scale: price_3 (created)",
      "STRIPE_PRICE_STARTER=price_1",
      "STRIPE_PRICE_GROWTH=price_2",
      "STRIPE_PRICE_SCALE=price_3",
    ].join("\n"),
  });
  expect(stripe.created.map((price) => [price["product_data[name]"], price.unit_amount])).toEqual([
    ["Agora (test) Starter", "10000"],
    ["Agora (test) Growth", "35000"],
    ["Agora (test) Scale", "100000"],
  ]);
});

// fails if: an unknown command reaches Stripe
it("refuses anything but `prices` with the usage", async () => {
  expect(await runPaymentsCommand({ secretKey: "key-never-real", baseUrl: "http://127.0.0.1:9" }, [])).toEqual({
    ok: false,
    output: USAGE,
  });
  expect(
    await runPaymentsCommand({ secretKey: "key-never-real", baseUrl: "http://127.0.0.1:9" }, ["prices", "--live"]),
  ).toEqual({ ok: false, output: USAGE });
});
