import type { ModelListResponse } from "@agora/contracts";

// #1225: how the agent's model picker names each provider of the catalog; Manage gets the names from the API.
const PROVIDER_NAMES: Record<string, string> = {
  openai: "OpenAI",
  "openai-codex": "OpenAI (subscription)",
  anthropic: "Anthropic",
  deepseek: "DeepSeek",
};

type Model = ModelListResponse["models"][number];

/**
 * #1225: the models by provider, in the catalog's order, narrowed to those whose name or provider has `search`
 * (ignoring case). `keep` stays in its group whatever the search, so the model chosen is never hidden from its picker.
 */
export function modelGroups(models: Model[], search: string, keep: string) {
  const query = search.trim().toLowerCase();
  const groups = new Map<string, { provider: string; name: string; models: Model[] }>();
  for (const model of models) {
    const name = PROVIDER_NAMES[model.provider] ?? model.provider;
    const shown =
      query === "" ||
      model.id === keep ||
      model.name.toLowerCase().includes(query) ||
      name.toLowerCase().includes(query);
    if (!shown) continue;
    const group = groups.get(model.provider) ?? { provider: model.provider, name, models: [] };
    group.models.push(model);
    groups.set(model.provider, group);
  }
  return [...groups.values()];
}
