import type { ModelProvider, SupportedModel } from "../../ports/model-provider.ts";

export type SubscriptionOptions = {
  codex?: string | undefined;
  anthropic?: string | undefined;
  workspaceIds: string[];
};

const MODELS: SupportedModel[] = [
  { id: "gpt-5.3-codex-spark", name: "GPT-5.3 Codex Spark (subscription)", provider: "openai-codex" },
  { id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6 (subscription)", provider: "anthropic" },
];

export const subscriptionModel = (id: string) => MODELS.find((model) => model.id === id);

/** ADR-0076: one static ModelProvider per configured subscription; no credential reaches the catalog. */
export function createSubscriptionModels(options: SubscriptionOptions): ModelProvider[] {
  return MODELS.filter((model) => (model.provider === "openai-codex" ? options.codex : options.anthropic)).map(
    (model) => ({
      async listModels(auth) {
        return auth && options.workspaceIds.includes(auth.workspaceId) ? [{ ...model }] : [];
      },
    }),
  );
}
