import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { ModelProvider, ProviderStatus, SupportedModel } from "../../ports/model-provider.ts";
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

/**
 * #1286: every source of models as one, the platform's catalog (the LLM gateway's or OpenAI's) and the subscriptions,
 * with the subscription's precedence of `listSupportedModels` and the statuses of the providers each source knows, so
 * Manage still shows a provider the gateway serves no model of as not configured.
 */
export function catalogSource(sources: ModelProvider[]): ModelProvider {
  return {
    listModels: (auth) => listSupportedModels({ modelProviders: sources }, auth),
    async providerStatus(auth): Promise<ProviderStatus[]> {
      const lists = await Promise.all(sources.map((source) => source.providerStatus?.(auth) ?? []));
      return lists.flat();
    },
  };
}

/** #950: whether the workspace's choice leaves the model on: neither it nor its provider switched off. */
const isAllowed = (model: SupportedModel, choice: ModelChoice) =>
  !choice.disabledProviders.includes(model.provider) && !choice.disabledModels.includes(model.id);

/** The default model the Owner chose, while the catalog still offers it on; none otherwise. */
export const chosenDefaultOf = (catalog: SupportedModel[], choice: ModelChoice) =>
  catalog.some((model) => model.id === choice.defaultModel && isAllowed(model, choice)) ? choice.defaultModel : null;

/** #1155: the model new agents start with when the Owner chose none and the workspace leaves it on. */
const PREFERRED_DEFAULT_MODEL = "gpt-6-luna";

/**
 * #1155: the workspace's default for a new agent. Every workspace has one while any model is on: the one the Owner
 * chose, else GPT-6 Luna when on, else the first model on, in the catalog's order. Computed, not stored, so a workspace
 * without a choice follows its catalog as it changes, and no agent already written changes model.
 */
export function defaultOf(catalog: SupportedModel[], choice: ModelChoice): string | null {
  const allowed = catalog.filter((model) => isAllowed(model, choice));
  return (
    chosenDefaultOf(catalog, choice) ??
    allowed.find((model) => model.id === PREFERRED_DEFAULT_MODEL)?.id ??
    allowed[0]?.id ??
    null
  );
}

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

/**
 * The model of Agora's own assistance (Metis, its Skill editor, Write with AI): the Owner's default, else the first
 * model on. #1155 left it out of scope, so it does not follow `defaultOf` to GPT-6 Luna.
 */
export function assistantModelOf(catalog: SupportedModel[], choice: ModelChoice): string | undefined {
  return chosenDefaultOf(catalog, choice) ?? catalog.find((model) => isAllowed(model, choice))?.id;
}

/** `assistantModelOf` for the workspace, reading its choice; `undefined` when no model is on. */
export async function findAssistantModel(
  deps: Pick<Deps, "db" | "modelProviders">,
  auth: AuthContext,
): Promise<string | undefined> {
  const [catalog, choice] = await Promise.all([listSupportedModels(deps, auth), findModelChoice(deps.db, auth)]);
  return assistantModelOf(catalog, choice);
}

/**
 * ADR-0121: the model of the agents Agora writes from a template: the Owner's default, else GPT-6 Luna while on; none
 * otherwise, so Agora never picks GPT-5 by itself. Unlike `defaultOf`, never the first model on.
 */
export async function findTemplateModel(
  deps: Pick<Deps, "db" | "modelProviders">,
  auth: AuthContext,
): Promise<string | null> {
  const [catalog, choice] = await Promise.all([listSupportedModels(deps, auth), findModelChoice(deps.db, auth)]);
  const preferred = catalog.find((model) => model.id === PREFERRED_DEFAULT_MODEL && isAllowed(model, choice));
  return chosenDefaultOf(catalog, choice) ?? preferred?.id ?? null;
}
