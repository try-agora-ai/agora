import { ensureStripePlanPrices, PAID_PLANS, PLAN_CATALOG } from "@agora/domain";

// ADR-0150: the operator creates or checks the paid plans' products and prices in Stripe's test mode, without a
// deploy: `bun run ops:payments prices` here, `node dist/payments.mjs prices` in the API's container. It prints the
// price ids for the configuration; nothing it prints is a secret.

export const USAGE = [
  "Usage: payments <command>",
  "  prices                           create or check each paid plan's monthly price in Stripe's test mode",
].join("\n");

type Outcome = { ok: boolean; output: string };

const capitalized = (name: string) => `${name.charAt(0).toUpperCase()}${name.slice(1)}`;

/** Runs one command and says what to print and whether it worked; nothing is printed here. */
export async function runPaymentsCommand(
  stripe: { secretKey: string; baseUrl?: string },
  args: string[],
): Promise<Outcome> {
  if (args.length !== 1 || args[0] !== "prices") return { ok: false, output: USAGE };
  const plans = PAID_PLANS.map((plan) => {
    const cents = PLAN_CATALOG[plan].monthlyPriceUsdCents;
    if (cents === null) throw new Error(`the paid plan ${plan} has no monthly price in the catalog`);
    return { plan, name: `Agora (test) ${capitalized(plan)}`, monthlyUsdCents: cents };
  });
  const ensured = await ensureStripePlanPrices(stripe, plans);
  const differs = ensured.filter((price) => price.outcome === "differs");
  return {
    ok: differs.length === 0,
    output: [
      ...ensured.map((price) => `${price.plan}: ${price.priceId} (${price.outcome})`),
      ...(differs.length > 0
        ? [`these prices differ from the catalog and were not changed: ${differs.map((p) => p.plan).join(", ")}`]
        : []),
      ...ensured.map((price) => `STRIPE_PRICE_${price.plan.toUpperCase()}=${price.priceId}`),
    ].join("\n"),
  };
}
