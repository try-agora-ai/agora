import type { SupportedModel } from "../../ports/model-provider.ts";

// #1225: the models agents may use by API key, ours and not read from a provider: which ones is a product and cost
// choice. Ids and names checked on 2026-11-23 against each provider's documentation (developers.openai.com models,
// platform.claude.com models overview, api-docs.deepseek.com pricing). The LLM gateway (ADR-0141) knows each one by
// its own id (`gateway-models.ts`) and decides which of them the founder's provider keys can call.
const MODELS: SupportedModel[] = [
  { id: "gpt-6.2-astra", name: "GPT-6.2 Astra", provider: "openai" },
  { id: "gpt-6.2-sol", name: "GPT-6.2 Sol", provider: "openai" },
  { id: "gpt-6.1-terra", name: "GPT-6.1 Terra", provider: "openai" },
  { id: "gpt-6.1-sol", name: "GPT-6.1 Sol", provider: "openai" },
  { id: "gpt-6-astra", name: "GPT-6 Astra", provider: "openai" },
  { id: "gpt-6-sol", name: "GPT-6 Sol", provider: "openai" },
  { id: "gpt-6-luna", name: "GPT-6 Luna", provider: "openai" },
  { id: "claude-fable-5-2", name: "Claude Fable 5.2", provider: "anthropic" },
  { id: "claude-opus-5-5", name: "Claude Opus 5.5", provider: "anthropic" },
  { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", provider: "anthropic" },
  { id: "claude-haiku-5-5", name: "Claude Haiku 5.5", provider: "anthropic" },
  { id: "deepseek-v4-pro", name: "DeepSeek V4 Pro", provider: "deepseek" },
  { id: "deepseek-flash", name: "DeepSeek V4.1 Flash", provider: "deepseek" },
];

/**
 * #1225: models no longer offered to a new or edited agent, which the agents that already use one keep running on,
 * by OpenAI directly. Named here so those agents still show the model's name.
 */
const RETIRED: SupportedModel[] = [
  { id: "gpt-5", name: "GPT-5", provider: "openai" },
  { id: "gpt-5-mini", name: "GPT-5 mini", provider: "openai" },
  { id: "gpt-4.1", name: "GPT-4.1", provider: "openai" },
  { id: "gpt-5.6-luna", name: "GPT-5.6 Luna", provider: "openai" },
];

/** The providers of the catalog, in the order Manage shows them. */
export const CATALOG_PROVIDERS = ["openai", "anthropic", "deepseek"] as const;

/** The catalog's models, each a copy, in the order the form shows them. */
export const catalogModels = (): SupportedModel[] => MODELS.map((model) => ({ ...model }));

/** #1254: the ids of every model an agent may run on by API key, offered or retired, for settings kept per model. */
export const catalogModelIds = (): string[] => [...MODELS, ...RETIRED].map((model) => model.id);

/** The catalog's model with this id, offered or `retired`; `undefined` for any other id. */
export const catalogModel = (id: string): (SupportedModel & { retired: boolean }) | undefined => {
  const offered = MODELS.find((model) => model.id === id);
  if (offered) return { ...offered, retired: false };
  const retired = RETIRED.find((model) => model.id === id);
  return retired && { ...retired, retired: true };
};

/** Whether the model is offered by API key: retired ones and others are not. */
export const isOfferedModel = (id: string) => MODELS.some((model) => model.id === id);
