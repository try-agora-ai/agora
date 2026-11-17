import type { AgentGateState } from "./decide-by-rules.ts";
import type { ParticipationDecision } from "./decide-participation.ts";

/** #1043: an agent that has not been in the conversation yet: never spoke, never asked to be quiet. */
export const EMPTY_GATE_STATE: AgentGateState = {
  lastSpokeAt: null,
  entries: [],
  silencedUntil: null,
  handRaised: false,
  pendingQuestion: null,
};

/**
 * The agent's state after a decision: the effects the gate returned, and, when it speaks, that it spoke now (its hand
 * comes down). Entries older than a day are dropped; no profile's cap window is that long.
 */
export function applyGateEffects(
  state: AgentGateState,
  decision: Pick<ParticipationDecision, "action" | "effects">,
  now: number,
): AgentGateState {
  const { effects } = decision;
  const next: AgentGateState = { ...state, entries: state.entries.filter((at) => now - at < 86_400_000) };
  if (effects.silencedUntil !== undefined) next.silencedUntil = effects.silencedUntil;
  if (effects.pendingQuestion !== undefined) next.pendingQuestion = effects.pendingQuestion;
  if (effects.handRaised !== undefined) next.handRaised = effects.handRaised;
  if (effects.entryAt !== undefined) next.entries = [...next.entries, effects.entryAt];
  if (decision.action === "speak") {
    next.lastSpokeAt = now;
    next.handRaised = false;
  }
  return next;
}
