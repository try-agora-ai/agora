import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { SupportedModel } from "../../ports/model-provider.ts";
import { findModelChoice, type ModelChoice } from "./agents.repo.ts";

/**
 * The models an agent can use: those of every provider (#16). The one place the catalog learns them, so adding a
 * provider changes nothing here.
 */
export async function listSupportedModels(
  deps: Pick<Deps, "modelProviders">,
  auth?: Pick<AuthContext, "workspaceId">,
): Promise<SupportedModel[]> {
  const lists = await Promise.all(deps.modelProviders.map((provider) => provider.listModels(auth)));
  const catalog = lists.flat();
  // ADR-0076: a workspace's configured subscription takes precedence for the same OpenAI model id.
  const subscriptionIds = new Set(
    catalog.filter((model) => model.provider === "openai-codex").map((model) => model.id),
  );
  return catalog.filter((model) => model.provider !== "openai" || !subscriptionIds.has(model.id));
}

/** #950: whether the workspace's choice leaves the model on: neither it nor its provider switched off. */
const isAllowed = (model: SupportedModel, choice: ModelChoice) =>
  !choice.disabledProviders.includes(model.provider) && !choice.disabledModels.includes(model.id);

/** The default model of the choice, while the catalog still offers it on; none otherwise. */
export const defaultOf = (catalog: SupportedModel[], choice: ModelChoice) =>
  catalog.some((model) => model.id === choice.defaultModel && isAllowed(model, choice)) ? choice.defaultModel : null;

/** Applies a choice read under the caller's lock without discovering providers inside a transaction. */
export function allowedModelsOf(catalog: SupportedModel[], choice: ModelChoice) {
  return { models: catalog.filter((model) => isAllowed(model, choice)), defaultModelId: defaultOf(catalog, choice) };
}

/**
 * #950: the models of the catalog the workspace leaves on, which a new or edited agent may use, and the default of a
 * new agent. The catalog itself still names the model of an agent that keeps one switched off since.
 */
export async function listAllowedModels(
  deps: Pick<Deps, "db" | "modelProviders">,
  auth: AuthContext,
): Promise<{ models: SupportedModel[]; defaultModelId: string | null }> {
  const [catalog, choice] = await Promise.all([listSupportedModels(deps, auth), findModelChoice(deps.db, auth)]);
  return allowedModelsOf(catalog, choice);
}
