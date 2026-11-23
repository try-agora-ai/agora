import type { ModelProvider, SupportedModel } from "../../ports/model-provider.ts";
import type { SubscriptionCredentialsOptions } from "./subscription-credentials.ts";

export type SubscriptionOptions = {
  providers: string[];
  workspaceIds: string[];
};

const MODELS: SupportedModel[] = [
  // #616: the Codex models pi 1.1.0 lists under OpenAI; Spark stays out, a Pro-only preview.
  { id: "gpt-6.1-sol", name: "GPT-6.1 Sol (subscription)", provider: "openai-codex" },
  { id: "gpt-6-sol", name: "GPT-6 Sol (subscription)", provider: "openai-codex" },
  { id: "gpt-6-luna", name: "GPT-6 Luna (subscription)", provider: "openai-codex" },
  { id: "gpt-6-astra", name: "GPT-6 Astra (subscription)", provider: "openai-codex" },
  { id: "gpt-5.6-sol", name: "GPT-5.6 Sol (subscription)", provider: "openai-codex" },
  { id: "gpt-5.6-luna", name: "GPT-5.6 Luna (subscription)", provider: "openai-codex" },
  { id: "gpt-5.6-terra", name: "GPT-5.6 Terra (subscription)", provider: "openai-codex" },
  { id: "gpt-5.5", name: "GPT-5.5 (subscription)", provider: "openai-codex" },
  { id: "gpt-5.3-codex", name: "GPT-5.3 Codex (subscription)", provider: "openai-codex" },
  { id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6 (subscription)", provider: "anthropic" },
];

/** #1254: the ids of the models a subscription may run, for settings kept per model. */
export const subscriptionModelIds = (): string[] => MODELS.map((model) => model.id);

export const subscriptionModel = (id: string) => MODELS.find((model) => model.id === id);

/**
 * ADR-0076: transport and telemetry select a subscription only when configured for this workspace. #1292: never for a
 * run whose agent chose the API key (`modelAccess: "api"`).
 */
export function configuredSubscriptionModel(
  input: { model: string; workspaceId?: string | undefined; modelAccess?: "api" | "subscription" | null | undefined },
  options?: Pick<SubscriptionCredentialsOptions, "workspaceIds" | "codex" | "anthropic">,
) {
  const { workspaceId } = input;
  const candidate = input.modelAccess === "api" ? undefined : subscriptionModel(input.model);
  return candidate &&
    workspaceId &&
    options?.workspaceIds.includes(workspaceId) &&
    (candidate.provider === "openai-codex" ? options.codex : options.anthropic)
    ? candidate
    : undefined;
}

/** ADR-0076: one static ModelProvider per configured subscription; no credential reaches the catalog. */
export function createSubscriptionModels(options?: SubscriptionOptions): ModelProvider[] {
  if (!options) return [];
  return MODELS.filter((model) => options.providers.includes(model.provider)).map((model) => ({
    async listModels(auth) {
      return auth && options.workspaceIds.includes(auth.workspaceId) ? [{ ...model, access: "subscription" }] : [];
    },
  }));
}
