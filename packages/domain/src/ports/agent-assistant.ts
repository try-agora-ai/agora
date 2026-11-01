// #761, ADR-0083: Metis in the agent's editor answers with the workspace's model, which only the Run Worker calls
// (ADR-0076). The API asks through this port; the implementation runs a short workflow on the Run Worker that carries
// ids only, as the draft's rewrite does (ADR-0084). No type of Temporal appears here.

/** Who asks Metis, and the ask's id: the keys of the ask and its answer in Valkey. */
export type AgentAssistAsk = { workspaceId: string; userId: string; requestId: string };

export type AgentAssistant = {
  /**
   * Has the Run Worker answer the ask left in Valkey for `ask`, and resolves once it wrote the answer next to it or gave
   * up: `false` when the Run Worker did not answer in time. Never rejects.
   */
  assist(ask: AgentAssistAsk): Promise<boolean>;
  /** Ends the connection; for the shutdown of whoever holds it. */
  close(): Promise<void>;
};
