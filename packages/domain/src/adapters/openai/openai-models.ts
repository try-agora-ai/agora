import type { ModelProvider, SupportedModel } from "../../ports/model-provider.ts";

// #16: OpenAI is the first provider. The list is ours, not read from OpenAI's API: which models agents may use is a
// product and cost choice, and listing them needs no key.
const MODELS: SupportedModel[] = [
  { id: "gpt-5", name: "GPT-5", provider: "openai" },
  { id: "gpt-5-mini", name: "GPT-5 mini", provider: "openai" },
  { id: "gpt-4.1", name: "GPT-4.1", provider: "openai" },
  { id: "gpt-6.1-sol", name: "GPT-6.1 Sol", provider: "openai" },
  { id: "gpt-6-sol", name: "GPT-6 Sol", provider: "openai" },
  { id: "gpt-6-luna", name: "GPT-6 Luna", provider: "openai" },
  { id: "gpt-6-astra", name: "GPT-6 Astra", provider: "openai" },
  { id: "gpt-5.6-luna", name: "GPT-5.6 Luna", provider: "openai" },
];

/**
 * OpenAI's models that agents may use. #646: `enabled` narrows them to those the environment's key is allowed to call,
 * so the form never offers a model every run of would fail; left out, all of them. An id outside the list is a mistake
 * of the configuration and stops the start.
 */
export function createOpenAiModels(enabled?: readonly string[]): ModelProvider {
  const unknown = enabled?.filter((id) => !MODELS.some((model) => model.id === id)) ?? [];
  if (unknown.length > 0) throw new Error(`Unknown OpenAI models: ${unknown.join(", ")}`);
  const offered = enabled ? MODELS.filter((model) => enabled.includes(model.id)) : MODELS;
  return {
    async listModels() {
      return offered.map((model) => ({ ...model }));
    },
  };
}
