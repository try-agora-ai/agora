import type { AgentUsage } from "./agent-runtime.ts";

// #1328: the judge of a line no rule decides, the same for a Room's chat and for a call (ADR-0117). With two or more
// people and no agent named, only a model can tell whether the line is to the agents (and which one answers) or between
// the people. The implementation wraps a provider's model; no type of it appears here.

export type TurnJudgeInput = {
  /** "text" is a Room's chat; "voice" is a call, whose lines are live captions with errors. */
  channel: "text" | "voice";
  /** The agents present, in the order they were brought, each with the description of its catalog entry. */
  agents: Array<{ name: string; description: string }>;
  /** The names of the people present. */
  people: string[];
  /** The last lines of the conversation, oldest first, the line to judge last. */
  lines: Array<{ speaker: string; text: string }>;
  /** Set when the rules already know an agent must answer (one person only, or a question no person answered). */
  mustAnswer: boolean;
};

/** Why the judge decided as it did, from a closed list; the reason goes to the log, never the line. */
export type TurnJudgeReason =
  | "to_an_agent"
  | "to_the_group"
  | "agent_expertise"
  | "between_people"
  | "acknowledgement"
  | "already_answered";

/** The agents that should answer the line (names of `agents`, usually one, several only when asked), or none. */
export type TurnJudgement = {
  agents: string[];
  reason: TurnJudgeReason;
  /** #1338: what the call cost, by Agora's price table; left out by an implementation that cannot tell. */
  usage?: AgentUsage | undefined;
};

export type TurnJudge = {
  /** The model behind the judgements. */
  readonly model: string;
  /** Aborting `signal` stops the call; it then rejects. Any failure rejects with a `TurnJudgeError`. */
  judge(input: TurnJudgeInput, options: { signal: AbortSignal }): Promise<TurnJudgement>;
};

/** The judge did not judge. The message carries the HTTP status at most, never what was said (ADR-0014). */
export class TurnJudgeError extends Error {
  override name = "TurnJudgeError";
  /**
   * #1338: what the call cost when the provider answered and was charged, but the answer was refused (a refusal, off
   * the schema): counts only (ADR-0014), for the caller to record.
   */
  usage?: AgentUsage | undefined;
}
