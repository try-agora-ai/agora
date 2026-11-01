// #709 (d), ADR-0084: a draft of a Room's message rewritten by the workspace's model, which only the Run Worker calls
// (its subscription's credential lives there, ADR-0076). The API asks through this port; the implementation runs a short
// workflow on the Run Worker that carries ids only. No type of Temporal appears here.

export type DraftRewriter = {
  /**
   * Has the Run Worker rewrite the draft left in Valkey under `requestId`, and resolves once it wrote the rewrite next to
   * it or gave up: `false` when the Run Worker did not answer in time. Never rejects.
   */
  rewrite(input: { workspaceId: string; requestId: string }): Promise<boolean>;
  /** Ends the connection; for the shutdown of whoever holds it. */
  close(): Promise<void>;
};
