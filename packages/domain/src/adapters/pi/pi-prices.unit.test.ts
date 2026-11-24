import { createModels, type Usage } from "@earendil-works/pi-ai";
import { calculateCost } from "@earendil-works/pi-ai/models";
import { deepseekProvider } from "@earendil-works/pi-ai/providers/deepseek";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { describe, expect, it } from "vitest";
import { catalogModel, catalogModels } from "../llm-gateway/model-catalog.ts";
import { costOfCall, modelPrice } from "../llm-gateway/model-prices.ts";
import { subscriptionModel, subscriptionModelIds } from "./subscription-models.ts";
import { subscriptionProviders } from "./subscription-providers.ts";

// #1313: our price table against the one pi 1.1.0 carries. They agree on every model pi knows, except where the
// provider's own page says otherwise; each such case is listed with what differs, so a pi update that fixes it, or a
// new disagreement, is seen here and decided.
const DIVERGES: Record<string, string> = {
  // platform.claude.com pricing, 2026-11-24: Sonnet 5.5 reads its cache at 0.05× the input (US$ 0.10), pi at 0.20.
  "claude-sonnet-5-5": "cacheRead",
};

const models = createModels();
models.setProvider(openaiProvider());
models.setProvider(deepseekProvider());
models.setProvider(subscriptionProviders().anthropic);

const usage = (input: number, output: number, cacheRead: number, cacheWrite: number, cacheWrite1h?: number): Usage => ({
  input,
  output,
  cacheRead,
  cacheWrite,
  ...(cacheWrite1h !== undefined && { cacheWrite1h }),
  totalTokens: input + output + cacheRead + cacheWrite,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
});

// A typical call, one past OpenAI's long band, one past Haiku's, and one with a write to the one-hour cache.
const CALLS = [
  usage(28_000, 2_500, 47_000, 0),
  usage(30_000, 4_000, 250_000, 1_000),
  usage(1_000, 500, 99_000, 1_000),
  usage(5_000, 800, 10_000, 20_000, 5_000),
];

// #1309: the retired models a run that began before its agent moved may still finish on.
const RETIRED = ["gpt-5", "gpt-5-mini", "gpt-4.1"];
const ids = [...new Set([...catalogModels().map((model) => model.id), ...subscriptionModelIds(), ...RETIRED])];
const piModel = (id: string) => {
  const provider = catalogModel(id)?.provider ?? subscriptionModel(id)?.provider ?? "openai";
  return models.getModel(provider === "openai-codex" ? "openai" : provider, id);
};
/** pi's model and our price of `id`, which the test expects both to have. */
const both = (id: string) => {
  const pi = piModel(id);
  const price = modelPrice(id);
  if (pi === undefined || price === undefined) throw new Error(`${id} is missing from pi or from our table`);
  return { pi, price };
};
const known = ids.filter((id) => piModel(id) !== undefined && DIVERGES[id] === undefined);

describe("our model prices against pi's", () => {
  // fails if: the table pi carries stops pricing like ours, so a pi update would have changed what a run costs
  it.each(known)("%s costs what pi says, within a millionth of a dollar", (id) => {
    const { pi, price } = both(id);
    for (const call of CALLS) {
      expect(
        Math.abs(costOfCall(price, call) - calculateCost(pi, { ...call, cost: { ...call.cost } }).total),
      ).toBeLessThan(0.000001);
    }
  });

  // fails if: pi came to agree with a model listed as diverging, so the exception no longer has a reason
  it.each(Object.entries(DIVERGES))("%s still differs from pi in its %s", (id, rate) => {
    const { pi, price } = both(id);
    expect(Reflect.get(price, rate)).not.toBe(Reflect.get(pi.cost, rate));
  });

  it("compares most of the catalog", () => {
    // The four stand-ins pi 1.1.0 does not list, and the diverging Sonnet 5.5, are the ones left out.
    expect(ids.length - known.length).toBe(5);
  });
});
