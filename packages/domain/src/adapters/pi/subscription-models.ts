import type { ModelProvider, SupportedModel } from "../../ports/model-provider.ts";

export type SubscriptionOptions = {
  providers: string[];
  workspaceIds: string[];
};

const MODELS: SupportedModel[] = [
  { id: "gpt-5.3-codex", name: "GPT-5.3 Codex (subscription)", provider: "openai-codex" },
  { id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6 (subscription)", provider: "anthropic" },
];

export const subscriptionModel = (id: string) => MODELS.find((model) => model.id === id);

/** ADR-0076: one static ModelProvider per configured subscription; no credential reaches the catalog. */
export function createSubscriptionModels(options?: SubscriptionOptions): ModelProvider[] {
  if (!options) return [];
  return MODELS.filter((model) => options.providers.includes(model.provider)).map((model) => ({
    async listModels(auth) {
      return auth && options.workspaceIds.includes(auth.workspaceId) ? [{ ...model }] : [];
    },
  }));
}
