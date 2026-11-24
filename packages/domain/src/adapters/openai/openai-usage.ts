import type { AgentUsage } from "../../ports/agent-runtime.ts";
import { assertModelPrices, costOfCall, MODEL_PRICES_VERSION, modelPrice } from "../llm-gateway/model-prices.ts";
import { field } from "./openai-structured-output.ts";

// #1338: what a call of these adapters cost, read from the Responses API's `usage` and priced by Agora's own table
// (ADR-0145), as a Run's calls are. They call OpenAI with Agora's key, so the billing path is always `api`.

/** Throws, naming it, when `model` has no price: an adapter is not created for a model it cannot bill (ADR-0145). */
export const assertPriced = (model: string): void => assertModelPrices([model]);

const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/**
 * The usage of one response of `model`: OpenAI counts the cached tokens inside `input_tokens` and the reasoning inside
 * `output_tokens`. Undefined when the response says nothing of its usage, or `model` has no price.
 */
export function usageOfResponse(body: unknown, model: string): AgentUsage | undefined {
  const usage = field(body, "usage");
  const price = modelPrice(model);
  if (typeof usage !== "object" || usage === null || price === undefined) return undefined;
  const cacheRead = count(field(field(usage, "input_tokens_details"), "cached_tokens"));
  const input = Math.max(0, count(field(usage, "input_tokens")) - cacheRead);
  const output = count(field(usage, "output_tokens"));
  return {
    inputTokens: input,
    outputTokens: output,
    reasoningTokens: count(field(field(usage, "output_tokens_details"), "reasoning_tokens")),
    cacheReadTokens: cacheRead,
    cacheWriteTokens: 0,
    totalTokens: input + cacheRead + output,
    costUsd: costOfCall(price, { input, output, cacheRead, cacheWrite: 0 }),
    billingPath: "api",
    priceVersion: MODEL_PRICES_VERSION,
  };
}
