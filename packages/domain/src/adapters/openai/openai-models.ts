import type { ModelProvider, SupportedModel } from "../../ports/model-provider.ts";

// #16: OpenAI is the first provider. The list is ours, not read from OpenAI's API: which models agents may use is a
// product and cost choice, and listing them needs no key.
const MODELS: SupportedModel[] = [
  { id: "gpt-5", name: "GPT-5", provider: "openai" },
  { id: "gpt-5-mini", name: "GPT-5 mini", provider: "openai" },
  { id: "gpt-4.1", name: "GPT-4.1", provider: "openai" },
];

/** OpenAI's models that agents may use. */
export function createOpenAiModels(): ModelProvider {
  return {
    async listModels() {
      return MODELS.map((model) => ({ ...model }));
    },
  };
}
