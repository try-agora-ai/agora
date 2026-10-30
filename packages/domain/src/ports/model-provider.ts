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
};

export type ModelProvider = {
  /** The models of this provider that agents may use. */
  listModels(auth?: Pick<AuthContext, "workspaceId">): Promise<SupportedModel[]>;
};
