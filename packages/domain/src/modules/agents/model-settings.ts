import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import type { SupportedModel } from "../../ports/model-provider.ts";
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
};

type SettingsDeps = Pick<Deps, "db" | "clock" | "modelProviders">;

// What Manage shows for the providers the catalog has. Any other one is shown by its id.
const PROVIDER_NAMES: Record<string, string> = {
  openai: "OpenAI",
  "openai-codex": "OpenAI (subscription)",
  anthropic: "Anthropic (subscription)",
};

const providerName = (id: string) => PROVIDER_NAMES[id] ?? id;

function viewOf(catalog: SupportedModel[], choice: ModelChoice): ModelSettingsView {
  const providers = [...new Set(catalog.map((model) => model.provider))].map((id) => ({
    id,
    name: providerName(id),
    enabled: !choice.disabledProviders.includes(id),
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

/** The workspace's models as Manage shows them; only an Owner reads them. */
export async function getModelSettings(
  deps: SettingsDeps,
  auth: AuthContext,
): Promise<Result<ModelSettingsView, { code: "forbidden" }>> {
  if (!canManageModels(auth)) return err({ code: "forbidden" });
  const [catalog, choice] = await Promise.all([listSupportedModels(deps, auth), findModelChoice(deps.db, auth)]);
  return ok(viewOf(catalog, choice));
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
  const catalog = await listSupportedModels(deps, auth);
  const known =
    input.disabledProviders.every((id) => catalog.some((model) => model.provider === id)) &&
    input.disabledModels.every((id) => catalog.some((model) => model.id === id));
  if (!known) return err({ code: "model_not_supported" });
  const choice: ModelChoice = {
    disabledProviders: [...new Set(input.disabledProviders)],
    disabledModels: [...new Set(input.disabledModels)],
    defaultModel: input.defaultModelId,
  };
  if (input.defaultModelId !== null && chosenDefaultOf(catalog, choice) === null) {
    return err({ code: "default_model_not_allowed" });
  }
  const now = deps.clock.now();
  return deps.db.transaction(async (tx) => {
    // ADR-0026: model changes serialize with agent creation on the workspace row.
    const caller = await lockWorkspaceAndReadCaller(tx, auth);
    if (!caller || !canManageModels(caller)) return err({ code: "forbidden" });
    await saveModelChoice(tx, auth, { id: uuidv7(now), choice, now });
    return ok(viewOf(catalog, choice));
  });
}
