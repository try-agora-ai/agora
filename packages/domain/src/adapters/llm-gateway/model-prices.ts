// #1313: what each model costs us, ours and versioned, not read from a library: changing a price is a decision, made
// here, with the provider's page it came from. Prices are US dollars per million tokens. A model without a price here
// does not run (`assertModelPrices`), so a new model enters the catalog with its price.

/** Changes with any price below: the span of each call to the model carries it (`agora.price.version`). */
export const MODEL_PRICES_VERSION = "2026-11-24";

type Rates = {
  /** Input neither read from nor written to the cache. */
  input: number;
  cacheRead: number;
  /** A write to the short-lived cache (Anthropic's 5 minutes, OpenAI's 30); a one-hour write costs twice the input. */
  cacheWrite: number;
  /** The reasoning tokens included: the providers charge them as output. */
  output: number;
};

export type ModelPrice = Rates & {
  /**
   * A call whose whole prompt (input, cache read and cache written) passes `inputTokensAbove` costs these rates on
   * every token, not only on the ones above it, as OpenAI and Anthropic charge it.
   */
  tiers?: Array<Rates & { inputTokensAbove: number }>;
  /** The provider's page the price was read on, and when. */
  source: string;
};

/** The tokens of one call, as the providers count them: `input` leaves out the cached ones. */
export type CallTokens = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** Of `cacheWrite`, the tokens written to the one-hour cache. */
  cacheWrite1h?: number | undefined;
};

const OPENAI = "https://developers.openai.com/api/docs/pricing, read 2026-11-24";
const ANTHROPIC = "https://platform.claude.com/docs/en/about-claude/pricing, read 2026-11-24";
// DeepSeek charges this in its peak hours (01:00–04:00 and 06:00–10:00 UTC on weekdays) and half of it otherwise. The
// run does not know which window the provider billed, so it counts the peak price: the cost is never below the real one.
const DEEPSEEK = "https://api-docs.deepseek.com/quick_start/pricing, read 2026-11-24 (peak price)";

/** OpenAI's long-context band: a prompt above 272k tokens. */
const openaiLong = (rates: Rates) => [{ inputTokensAbove: 272_000, ...rates }];

const PRICES: Record<string, ModelPrice> = {
  // The catalog, by API key (ADR-0141).
  "gpt-6.2-astra": {
    input: 8,
    cacheRead: 0.4,
    cacheWrite: 10,
    output: 40,
    tiers: openaiLong({ input: 16, cacheRead: 0.8, cacheWrite: 20, output: 60 }),
    source: OPENAI,
  },
  "gpt-6.2-sol": {
    input: 2,
    cacheRead: 0.1,
    cacheWrite: 2.5,
    output: 10,
    tiers: openaiLong({ input: 4, cacheRead: 0.2, cacheWrite: 5, output: 15 }),
    source: OPENAI,
  },
  "gpt-6.1-terra": {
    input: 1,
    cacheRead: 0.05,
    cacheWrite: 1.25,
    output: 5,
    tiers: openaiLong({ input: 2, cacheRead: 0.1, cacheWrite: 2.5, output: 7.5 }),
    source: OPENAI,
  },
  "gpt-6.1-sol": {
    input: 2,
    cacheRead: 0.1,
    cacheWrite: 2.5,
    output: 10,
    tiers: openaiLong({ input: 4, cacheRead: 0.2, cacheWrite: 5, output: 15 }),
    source: OPENAI,
  },
  "gpt-6-astra": {
    input: 10,
    cacheRead: 1,
    cacheWrite: 12.5,
    output: 50,
    tiers: openaiLong({ input: 20, cacheRead: 2, cacheWrite: 25, output: 75 }),
    source: OPENAI,
  },
  "gpt-6-sol": {
    input: 2,
    cacheRead: 0.2,
    cacheWrite: 2.5,
    output: 10,
    tiers: openaiLong({ input: 4, cacheRead: 0.4, cacheWrite: 5, output: 15 }),
    source: OPENAI,
  },
  "gpt-6-luna": {
    input: 0.1,
    cacheRead: 0.01,
    cacheWrite: 0.125,
    output: 0.5,
    tiers: openaiLong({ input: 0.2, cacheRead: 0.02, cacheWrite: 0.25, output: 0.75 }),
    source: OPENAI,
  },
  // Anthropic's 1M window is priced the same throughout, except Haiku 5.5's.
  "claude-fable-5-2": { input: 8, cacheRead: 0.2, cacheWrite: 10, output: 40, source: ANTHROPIC },
  "claude-opus-5-5": { input: 4, cacheRead: 0.2, cacheWrite: 5, output: 20, source: ANTHROPIC },
  "claude-sonnet-5-5": { input: 2, cacheRead: 0.1, cacheWrite: 2.5, output: 10, source: ANTHROPIC },
  "claude-haiku-5-5": {
    input: 0.1,
    cacheRead: 0.01,
    cacheWrite: 0.125,
    output: 0.5,
    tiers: [{ inputTokensAbove: 100_000, input: 0.5, cacheRead: 0.05, cacheWrite: 0.625, output: 2.5 }],
    source: ANTHROPIC,
  },
  "deepseek-v4-pro": { input: 1.32, cacheRead: 0.044, cacheWrite: 0, output: 3.96, source: DEEPSEEK },
  "deepseek-flash": { input: 0.3, cacheRead: 0.006, cacheWrite: 0, output: 1.2, source: DEEPSEEK },
  // The subscriptions' models outside the catalog (ADR-0076): a run through a subscription records what the same call
  // would cost by API key.
  "gpt-5.6-sol": {
    input: 4,
    cacheRead: 0.4,
    cacheWrite: 5,
    output: 20,
    tiers: openaiLong({ input: 8, cacheRead: 0.8, cacheWrite: 10, output: 30 }),
    source: OPENAI,
  },
  "gpt-5.6-terra": {
    input: 2,
    cacheRead: 0.2,
    cacheWrite: 2.5,
    output: 12,
    tiers: openaiLong({ input: 4, cacheRead: 0.4, cacheWrite: 5, output: 18 }),
    source: OPENAI,
  },
  "gpt-5.6-luna": {
    input: 0.2,
    cacheRead: 0.02,
    cacheWrite: 0.25,
    output: 1.2,
    tiers: openaiLong({ input: 0.4, cacheRead: 0.04, cacheWrite: 0.5, output: 1.8 }),
    source: OPENAI,
  },
  // OpenAI lists no cache write for these two.
  "gpt-5.5": {
    input: 5,
    cacheRead: 0.5,
    cacheWrite: 0,
    output: 30,
    tiers: openaiLong({ input: 10, cacheRead: 1, cacheWrite: 0, output: 45 }),
    source: OPENAI,
  },
  "gpt-5.3-codex": { input: 1.75, cacheRead: 0.175, cacheWrite: 0, output: 14, source: OPENAI },
  "claude-sonnet-4-6": { input: 3, cacheRead: 0.3, cacheWrite: 3.75, output: 15, source: ANTHROPIC },
  // Retired (#1309): no agent uses them, but a run that began before its agent moved finishes on OpenAI directly, and
  // its calls are priced. No service is required to price them at start.
  "gpt-5": { input: 1.25, cacheRead: 0.125, cacheWrite: 0, output: 10, source: OPENAI },
  "gpt-5-mini": { input: 0.25, cacheRead: 0.025, cacheWrite: 0, output: 2, source: OPENAI },
  "gpt-4.1": { input: 2, cacheRead: 0.5, cacheWrite: 0, output: 8, source: OPENAI },
};

/** The price of the model with this id; `undefined` for a model this table does not know. */
export const modelPrice = (id: string): ModelPrice | undefined => (Object.hasOwn(PRICES, id) ? PRICES[id] : undefined);

/** What one call cost, in US dollars: the band of its whole prompt, then each kind of token at its rate. */
export function costOfCall(price: ModelPrice, tokens: CallTokens): number {
  const prompt = tokens.input + tokens.cacheRead + tokens.cacheWrite;
  let rates: Rates = price;
  let above = -1;
  for (const tier of price.tiers ?? []) {
    if (prompt > tier.inputTokensAbove && tier.inputTokensAbove > above) {
      rates = tier;
      above = tier.inputTokensAbove;
    }
  }
  const longWrite = tokens.cacheWrite1h ?? 0;
  return (
    (rates.input * tokens.input +
      rates.output * tokens.output +
      rates.cacheRead * tokens.cacheRead +
      rates.cacheWrite * (tokens.cacheWrite - longWrite) +
      rates.input * 2 * longWrite) /
    1_000_000
  );
}

/** Of `ids`, the models without a price. */
export const missingModelPrices = (ids: string[]): string[] => ids.filter((id) => modelPrice(id) === undefined);

/** Throws, naming them, when any of `ids` has no price: a service does not start with a model it cannot price. */
export function assertModelPrices(ids: string[]): void {
  const missing = missingModelPrices(ids);
  if (missing.length > 0) throw new Error(`No price in model-prices.ts for: ${missing.join(", ")}`);
}
