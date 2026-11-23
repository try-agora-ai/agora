import type { AuthContext } from "../platform/auth-context.ts";

// The providers of language models. The catalog of agents only lists their models (#16); generating a reply comes
// with the run (#18). No type of a provider's SDK appears here.

/** A model an agent can use, as the agent form shows it. */
export type SupportedModel = {
  /** The provider's own id of the model, stored in agent_version.model. */
  id: string;
  /** What the form shows. */
  name: string;
  provider: string;
  /**
   * #1292: a model run by the workspace's subscription, not by API key. The catalog names it `subscription:<id>`, so a
   * model offered both ways is two choices.
   */
  access?: "subscription" | undefined;
};

/**
 * #1225: whether a provider can be used: `ready`, it has models; `not_configured`, where they come from (the LLM
 * gateway) offers none of them; `unreachable`, that place did not answer.
 */
export type ProviderStatus = { provider: string; status: "ready" | "not_configured" | "unreachable" };

export type ModelProvider = {
  /** The models of this provider that agents may use. */
  listModels(auth?: Pick<AuthContext, "workspaceId">): Promise<SupportedModel[]>;
  /**
   * #1225: the providers this source knows, with whether each one is ready, so Manage shows a provider it offers no
   * model of. Without it, the providers of `listModels` are the ready ones.
   */
  providerStatus?(auth?: Pick<AuthContext, "workspaceId">): Promise<ProviderStatus[]>;
};
