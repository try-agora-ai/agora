import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { ModelProvider, ProviderStatus, SupportedModel } from "../../ports/model-provider.ts";
import { findModelChoice, type ModelAccess, type ModelChoice } from "./agents.repo.ts";

/** #1292: how the catalog names the subscription's way to a model, which the API key may offer too. */
const SUBSCRIPTION_PREFIX = "subscription:";

/**
 * #1292: the model and how it is reached, out of a choice of the catalog: `subscription:<id>` is the subscription's,
 * any other id the API key's.
 */
export function modelOfChoice(choice: string): { model: string; modelAccess: ModelAccess } {
  return choice.startsWith(SUBSCRIPTION_PREFIX)
    ? { model: choice.slice(SUBSCRIPTION_PREFIX.length), modelAccess: "subscription" }
    : { model: choice, modelAccess: "api" };
}

/**
 * #1292: the choice of the catalog a version runs as. Only one by API key never runs by the subscription; one by the
 * subscription, or from before #1292 (no access), runs by it while the workspace has one for the model, which is when
 * the catalog lists the subscription's way to it, and by the API key otherwise (`configuredSubscriptionModel`).
 */
export function choiceOfVersion(
  version: { model: string; modelAccess: ModelAccess | null },
  catalog: readonly Pick<SupportedModel, "id">[],
): string {
  const subscription = `${SUBSCRIPTION_PREFIX}${version.model}`;
  if (version.modelAccess === "api") return version.model;
  return catalog.some((model) => model.id === subscription) ? subscription : version.model;
}

/**
 * The models an agent can use: those of every provider (#16). The one place the catalog learns them, so adding a
 * provider changes nothing here. #1292: a model a subscription runs is named `subscription:<id>`, so one the API key
 * also offers is two choices, and each keeps its own switch in Manage.
 */
export async function listSupportedModels(
  deps: Pick<Deps, "modelProviders">,
  auth?: Pick<AuthContext, "workspaceId">,
): Promise<SupportedModel[]> {
  const lists = await Promise.all(deps.modelProviders.map((provider) => provider.listModels(auth)));
  return lists
    .flat()
    .map(({ access, ...model }) =>
      access === "subscription" ? { ...model, id: `${SUBSCRIPTION_PREFIX}${model.id}` } : model,
    );
}

/**
 * #1286: every source of models as one, the platform's catalog (the LLM gateway's or OpenAI's) and the subscriptions,
 * named as `listSupportedModels` names them, and the statuses of the providers each source knows, so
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

/**
 * #1155: the model new agents start with when the Owner chose none and the workspace leaves it on. #1292: by API key
 * (the LLM gateway) before the subscription, which hangs on one person's account staying signed in.
 */
const PREFERRED_DEFAULT_MODELS = ["gpt-6-luna", `${SUBSCRIPTION_PREFIX}gpt-6-luna`];

const preferredOf = (allowed: SupportedModel[]) =>
  PREFERRED_DEFAULT_MODELS.map((id) => allowed.find((model) => model.id === id)).find((model) => model !== undefined);

/**
 * #1155: the workspace's default for a new agent. Every workspace has one while any model is on: the one the Owner
 * chose, else GPT-6 Luna when on, else the first model on, in the catalog's order. Computed, not stored, so a workspace
 * without a choice follows its catalog as it changes, and no agent already written changes model.
 */
export function defaultOf(catalog: SupportedModel[], choice: ModelChoice): string | null {
  const allowed = catalog.filter((model) => isAllowed(model, choice));
  return chosenDefaultOf(catalog, choice) ?? preferredOf(allowed)?.id ?? allowed[0]?.id ?? null;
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
  const chosen = assistantModelOf(catalog, choice);
  // #1292: the assistance runs as before #1292, by the subscription when the workspace has one for the model.
  return chosen === undefined ? undefined : modelOfChoice(chosen).model;
}

/** #1410: a model of the GPT-5 family, by API key or by subscription. */
const isGpt5 = (id: string) =>
  /^gpt-5([.-]|$)/.test(id.startsWith(SUBSCRIPTION_PREFIX) ? id.slice(SUBSCRIPTION_PREFIX.length) : id);

/**
 * ADR-0121: the model of the agents Agora writes from a template: the Owner's default, else GPT-6 Luna while on; none
 * otherwise. Unlike `defaultOf`, never the first model on. #1410 (founder's rule of 2026-11-13: never GPT-5): an Owner's
 * default of the GPT-5 family is passed over too, so no template agent is ever written on GPT-5.
 */
export async function findTemplateModel(
  deps: Pick<Deps, "db" | "modelProviders">,
  auth: AuthContext,
): Promise<string | null> {
  const [catalog, choice] = await Promise.all([listSupportedModels(deps, auth), findModelChoice(deps.db, auth)]);
  const preferred = preferredOf(catalog.filter((model) => isAllowed(model, choice)));
  const chosen = chosenDefaultOf(catalog, choice);
  return (chosen !== null && !isGpt5(chosen) ? chosen : undefined) ?? preferred?.id ?? null;
}
