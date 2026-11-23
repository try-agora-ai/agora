import type { ModelProvider } from "../../ports/model-provider.ts";
import { catalogModels } from "../llm-gateway/model-catalog.ts";

/**
 * OpenAI's models of the catalog, called by OpenAI directly: the catalog without the LLM gateway (#1225, ADR-0141).
 * #646: `enabled` narrows them to those the environment's key is allowed to call, so the form never offers a model
 * every run of would fail; left out, all of them. An id outside the list is a mistake of the configuration and stops
 * the start.
 */
export function createOpenAiModels(enabled?: readonly string[]): ModelProvider {
  const models = catalogModels().filter((model) => model.provider === "openai");
  const unknown = enabled?.filter((id) => !models.some((model) => model.id === id)) ?? [];
  if (unknown.length > 0) throw new Error(`Unknown OpenAI models: ${unknown.join(", ")}`);
  const offered = enabled ? models.filter((model) => enabled.includes(model.id)) : models;
  return {
    async listModels() {
      return offered.map((model) => ({ ...model }));
    },
  };
}
