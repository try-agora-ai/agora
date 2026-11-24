import type { AgentUsage } from "./agent-runtime.ts";

// #1045 (#539): the classifier that proposes whether an agent should enter a conversation nobody called it into, and
// why. It only proposes: the rules before it and the thresholds after it decide (ADR-0117). The implementation wraps a
// provider's model; no type of it appears here, and swapping the provider swaps the adapter only.

/** Why the agent would enter, from a closed list; `nothing_to_add` is the proposal to stay silent. */
export type ProactivityReason =
  | "has_needed_fact"
  | "contradicts_record"
  | "unanswered_question"
  | "corrects_mistake"
  | "nothing_to_add";

/** What the classifier reads: who the agent is, the last lines, and what could ground an entry. */
export type ProactivityInput = {
  profile: "room" | "call";
  agent: { name: string; description: string };
  /** The last lines of the conversation, oldest first, the trigger last. */
  lines: Array<{ speaker: string; text: string }>;
  /** Items of the Room memory related to the conversation, as text. */
  record: string[];
  /** Names of the Collections the agent reads in this Room. */
  collections: string[];
  /** Set when the rules found a person's question that went unanswered. */
  hint: "unanswered_question" | null;
};

/** The proposal: a reason and how sure the classifier is that entering helps, from 0 to 1. */
export type ProactivityProposal = {
  reason: ProactivityReason;
  score: number;
  /** #1338: what the call cost, by Agora's price table; left out by an implementation that cannot tell. */
  usage?: AgentUsage | undefined;
};

export type ProactivityClassifier = {
  /** The model behind the proposals, recorded with each decision. */
  readonly model: string;
  /** Aborting `signal` stops the call; it then rejects. Any failure rejects with a `ProactivityClassifierError`. */
  propose(input: ProactivityInput, options: { signal: AbortSignal }): Promise<ProactivityProposal>;
};

/**
 * The classifier did not propose: its provider refused or failed, or answered off the schema. The message carries the
 * HTTP status at most, never what the provider said, which may quote the conversation (ADR-0014).
 */
export class ProactivityClassifierError extends Error {
  override name = "ProactivityClassifierError";
}
