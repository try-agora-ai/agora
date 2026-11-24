import { describe, expect, it } from "vitest";
import { subscriptionModelIds } from "../pi/subscription-models.ts";
import { catalogModels } from "./model-catalog.ts";
import { assertModelPrices, costOfCall, MODEL_PRICES_VERSION, missingModelPrices, modelPrice } from "./model-prices.ts";

/** The price of `id`, which the test expects the table to have. */
const priceOf = (id: string) => {
  const price = modelPrice(id);
  if (price === undefined) throw new Error(`no price for ${id}`);
  return price;
};

const tokens = (input: number, output: number, cacheRead = 0, cacheWrite = 0) => ({
  input,
  output,
  cacheRead,
  cacheWrite,
});

describe("model prices", () => {
  // fails if: a model the catalog offers, or one a subscription runs, has no price of its own
  it("prices every model of the catalog and of the subscriptions", () => {
    expect(missingModelPrices([...catalogModels().map((model) => model.id), ...subscriptionModelIds()])).toEqual([]);
  });

  // fails if: a service starts with a model it cannot price
  it("refuses to start with a model without a price, naming it", () => {
    expect(() => assertModelPrices(["gpt-6-luna", "gpt-unpriced", "other-unpriced"])).toThrow(
      "No price in model-prices.ts for: gpt-unpriced, other-unpriced",
    );
    expect(() => assertModelPrices(["gpt-6-luna"])).not.toThrow();
  });

  it("has a dated version", () => {
    expect(MODEL_PRICES_VERSION).toBe("2026-11-24");
  });

  // fails if: a stand-in is priced as the model it runs as, not as itself
  it.each([
    // 100k input, 100k output, 50k read from the cache and 50k written to it: a prompt of 200k, below every band.
    ["gpt-6.2-astra", 0.8 + 4 + 0.02 + 0.5],
    ["gpt-6.2-sol", 0.2 + 1 + 0.005 + 0.125],
    ["gpt-6.1-terra", 0.1 + 0.5 + 0.0025 + 0.0625],
    ["claude-fable-5-2", 0.8 + 4 + 0.01 + 0.5],
    ["claude-sonnet-5-5", 0.2 + 1 + 0.005 + 0.125],
  ])("prices %s by its own provider's table", (model, usd) => {
    expect(costOfCall(priceOf(model), tokens(100_000, 100_000, 50_000, 50_000))).toBeCloseTo(usd, 9);
  });

  // fails if: the long-prompt band is missed, or applied below its threshold or to the extra tokens only
  it.each([
    // GPT-6 Luna: 0.10 / 0.50 up to 272k tokens of prompt (cached included), 0.20 / 0.75 above, for the whole call.
    ["gpt-6-luna", tokens(272_000, 1_000_000), 0.0272 + 0.5],
    ["gpt-6-luna", tokens(200_000, 1_000_000, 72_000), 0.02 + 0.5 + 0.00072],
    ["gpt-6-luna", tokens(200_000, 1_000_000, 72_001), 0.04 + 0.75 + 0.00144002],
    // Claude Haiku 5.5: 0.10 / 0.50 up to 100k tokens of prompt, 0.50 / 2.50 above.
    ["claude-haiku-5-5", tokens(100_000, 1_000_000), 0.01 + 0.5],
    ["claude-haiku-5-5", tokens(50_000, 1_000_000, 0, 50_001), 0.025 + 2.5 + 0.031250625],
  ])("prices %s by the band of its whole prompt (%o)", (model, usage, usd) => {
    expect(costOfCall(priceOf(model), usage)).toBeCloseTo(usd, 9);
  });

  // fails if: a write to the one-hour cache is priced as a five-minute one
  it("prices writes to the one-hour cache at twice the input", () => {
    // Claude Sonnet 5.5: 1M written, a quarter of it for an hour: 750k × 2.50 + 250k × 4.
    expect(
      costOfCall(priceOf("claude-sonnet-5-5"), { ...tokens(0, 0, 0, 1_000_000), cacheWrite1h: 250_000 }),
    ).toBeCloseTo(1.875 + 1, 9);
  });

  it("knows no model outside the table", () => {
    expect(modelPrice("gpt-unpriced")).toBeUndefined();
  });
});
