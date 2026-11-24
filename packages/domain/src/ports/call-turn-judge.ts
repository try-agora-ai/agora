import type { AgentUsage } from "./agent-runtime.ts";

// #1307: the judge of a call's open line. With two or more people and no agent named, only a model can tell whether a
// line is to the agents (answer it) or between people (stay out). It is the voice's own, not the written chat's
// ProactivityClassifier (ADR-0117): it leans to answering, and keeps out only of talk plainly between people. The
// implementation wraps a provider's model; no type of it appears here.

export type CallTurnJudgeInput = {
  /** The agents in the call, by name, in the order they were brought. */
  agents: string[];
  /** The last lines of the call, oldest first, the line to judge last. */
  lines: Array<{ speaker: string; text: string }>;
};

/** The agent that should answer the line, one of `agents`; null when the line is between people. */
export type CallTurnJudgement = {
  agent: string | null;
  /** #1338: what the call cost, by Agora's price table; left out by an implementation that cannot tell. */
  usage?: AgentUsage | undefined;
};

export type CallTurnJudge = {
  /** The model behind the judgements. */
  readonly model: string;
  /** Aborting `signal` stops the call; it then rejects. Any failure rejects with a `CallTurnJudgeError`. */
  judge(input: CallTurnJudgeInput, options: { signal: AbortSignal }): Promise<CallTurnJudgement>;
};

/** The judge did not judge. The message carries the HTTP status at most, never what was said (ADR-0014). */
export class CallTurnJudgeError extends Error {
  override name = "CallTurnJudgeError";
}
