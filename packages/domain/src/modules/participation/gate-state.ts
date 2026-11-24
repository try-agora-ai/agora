// #1043, #1328: what a call keeps of each of its agents between lines (the Room's chat keeps nothing: it reads the
// recent lines). Stored as is in `call_agent.gate`, so its shape only grows.

export type AgentGateState = {
  /** When the agent last spoke in this call, called or not. */
  lastSpokeAt: number | null;
  /** #1045: uncalled entries of the participation gate before #1328; kept so stored states still read. */
  entries: number[];
  /** Asked to be quiet: silent on its own until then, or until called by name. */
  silencedUntil: number | null;
  /** The agent's hand is up and not yet answered (the meeting setting "raise_hand"). */
  handRaised: boolean;
  /** A person's question no one answered yet, by seq and when it was asked. */
  pendingQuestion: { seq: number; askedAt: number } | null;
};

/** An agent that has not been in the conversation yet: never spoke, never asked to be quiet. */
export const EMPTY_GATE_STATE: AgentGateState = {
  lastSpokeAt: null,
  entries: [],
  silencedUntil: null,
  handRaised: false,
  pendingQuestion: null,
};
