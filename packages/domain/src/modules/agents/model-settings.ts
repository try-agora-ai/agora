import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import type { ProviderStatus, SupportedModel } from "../../ports/model-provider.ts";
import { lockWorkspaceAndReadCaller } from "../identity/index.ts";
import { canManageModels } from "../policy/index.ts";
import { findModelChoice, type ModelChoice, saveModelChoice } from "./agents.repo.ts";
import { chosenDefaultOf, defaultOf, listSupportedModels } from "./models.ts";

/** Manage → Models (#950): each provider of the catalog with its models, which are on, and the default. */
export type ModelSettingsView = {
  providers: Array<{
    id: string;
    name: string;
    enabled: boolean;
    /** #1225: whether the provider can be used now; one that is not shows with no models. */
    status: ProviderStatus["status"];
    /** `enabled` is the model's own switch; a provider switched off leaves none of its models usable. */
    models: Array<{ id: string; name: string; enabled: boolean }>;
  }>;
  defaultModelId: string | null;
  /** #1155: whether the Owner chose the default, or it follows the catalog. */
  defaultModelChosen: boolean;
};

export type ModelSettingsInput = {
  disabledProviders: string[];
  disabledModels: string[];
  defaultModelId: string | null;
  /**
   * #1225: the providers and models the page showed, whose switches the choice speaks for; the saved choice of any
   * other stays. Without it, those of the catalog now.
   */
  shown?: { providers: string[]; models: string[] } | undefined;
};

type SettingsDeps = Pick<Deps, "db" | "clock" | "modelProviders">;

// What Manage shows for the providers the catalog has. Any other one is shown by its id.
// #1225: Anthropic groups its API models and the subscription's, whose names say "(subscription)".
const PROVIDER_NAMES: Record<string, string> = {
  openai: "OpenAI",
  "openai-codex": "OpenAI (subscription)",
  anthropic: "Anthropic",
  deepseek: "DeepSeek",
};

const providerName = (id: string) => PROVIDER_NAMES[id] ?? id;

/**
 * #1225: every provider a source of models knows, with whether it is ready: one with models in the catalog is; the
 * others say why not (the LLM gateway has none of them, or did not answer).
 */
async function providerStatusesOf(deps: Pick<Deps, "modelProviders">, auth: AuthContext) {
  const lists = await Promise.all(deps.modelProviders.map((provider) => provider.providerStatus?.(auth) ?? []));
  return lists.flat();
}

function viewOf(catalog: SupportedModel[], choice: ModelChoice, statuses: ProviderStatus[] = []): ModelSettingsView {
  // The providers the sources know, in their order, then any other the catalog has, in the catalog's order.
  const ids = [...new Set([...statuses.map((each) => each.provider), ...catalog.map((model) => model.provider)])];
  const providers = ids.map((id) => ({
    id,
    name: providerName(id),
    enabled: !choice.disabledProviders.includes(id),
    status: catalog.some((model) => model.provider === id)
      ? ("ready" as const)
      : (statuses.find((each) => each.provider === id)?.status ?? "not_configured"),
    models: catalog
      .filter((model) => model.provider === id)
      .map((model) => ({ id: model.id, name: model.name, enabled: !choice.disabledModels.includes(model.id) })),
  }));
  return {
    providers,
    defaultModelId: defaultOf(catalog, choice),
    defaultModelChosen: chosenDefaultOf(catalog, choice) !== null,
  };
}

/**
 * #1225: the choice asked for, plus what the saved one says of the providers and models the page did not show (the
 * LLM gateway did not list them when it read): their switches were not in it, so saving does not erase them, and they
 * come back as they were. A chosen default the page did not show stays chosen unless the Owner chose another.
 */
function keepingWhatIsOut(
  asked: ModelChoice,
  saved: ModelChoice,
  shownModels: Set<string>,
  providers: Set<string>,
): ModelChoice {
  const listed = (id: string) => shownModels.has(id);
  const defaultOut = saved.defaultModel !== null && !listed(saved.defaultModel);
  return {
    disabledProviders: [
      ...new Set([...asked.disabledProviders, ...saved.disabledProviders.filter((id) => !providers.has(id))]),
    ],
    disabledModels: [...new Set([...asked.disabledModels, ...saved.disabledModels.filter((id) => !listed(id))])],
    defaultModel: asked.defaultModel ?? (defaultOut ? saved.defaultModel : null),
  };
}

/** The workspace's models as Manage shows them; only an Owner reads them. */
export async function getModelSettings(
  deps: SettingsDeps,
  auth: AuthContext,
): Promise<Result<ModelSettingsView, { code: "forbidden" }>> {
  if (!canManageModels(auth)) return err({ code: "forbidden" });
  const [catalog, choice, statuses] = await Promise.all([
    listSupportedModels(deps, auth),
    findModelChoice(deps.db, auth),
    providerStatusesOf(deps, auth),
  ]);
  return ok(viewOf(catalog, choice, statuses));
}

/**
 * An Owner saves the whole choice at once: what is switched off and the default. Every id is one of the workspace's
 * catalog, and the default one left on. Agents that use a model switched off keep it until they are edited.
 */
export async function saveModelSettings(
  deps: SettingsDeps,
  auth: AuthContext,
  input: ModelSettingsInput,
): Promise<
  Result<
    ModelSettingsView,
    { code: "forbidden" } | { code: "model_not_supported" } | { code: "default_model_not_allowed" }
  >
> {
  if (!canManageModels(auth)) return err({ code: "forbidden" });
  const [catalog, statuses] = await Promise.all([listSupportedModels(deps, auth), providerStatusesOf(deps, auth)]);
  // #1225: a provider Manage shows without models (not configured in the gateway) may be switched off too.
  const providers = new Set([...catalog.map((model) => model.provider), ...statuses.map((each) => each.provider)]);
  const known =
    input.disabledProviders.every((id) => providers.has(id)) &&
    input.disabledModels.every((id) => catalog.some((model) => model.id === id));
  if (!known) return err({ code: "model_not_supported" });
  const asked: ModelChoice = {
    disabledProviders: [...new Set(input.disabledProviders)],
    disabledModels: [...new Set(input.disabledModels)],
    defaultModel: input.defaultModelId,
  };
  if (input.defaultModelId !== null && chosenDefaultOf(catalog, asked) === null) {
    return err({ code: "default_model_not_allowed" });
  }
  const now = deps.clock.now();
  return deps.db.transaction(async (tx) => {
    // ADR-0026: model changes serialize with agent creation on the workspace row.
    const caller = await lockWorkspaceAndReadCaller(tx, auth);
    if (!caller || !canManageModels(caller)) return err({ code: "forbidden" });
    const shown = {
      models: new Set(input.shown?.models ?? catalog.map((model) => model.id)),
      providers: input.shown ? new Set(input.shown.providers) : providers,
    };
    const choice = keepingWhatIsOut(asked, await findModelChoice(tx, auth), shown.models, shown.providers);
    await saveModelChoice(tx, auth, { id: uuidv7(now), choice, now });
    return ok(viewOf(catalog, choice, statuses));
  });
}
