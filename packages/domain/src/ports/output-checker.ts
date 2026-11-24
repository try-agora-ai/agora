import type { AgentUsage } from "./agent-runtime.ts";

// #302: the Output Checker, the classifier that asks whether a posted reply says something the chunks the run
// received do not support. In shadow (ADR-0057): it only scores and records, never holds nor releases a reply. The
// implementation wraps a provider's model; no type of it appears here, and swapping the provider swaps the adapter
// only (P4 of #3: OpenAI now, the Jev later).

/** What the classifier reads: the reply's text and the text of each chunk the run received. */
export type OutputCheckInput = { reply: string; sources: string[] };

/**
 * The classifier's answer: whether the reply is supported by the chunks, and how well, from 0 (nothing it says is
 * supported) to 1 (everything is).
 */
export type OutputCheckVerdict = {
  verdict: "supported" | "unsupported";
  score: number;
  /** #1338: what the call cost, by Agora's price table; left out by an implementation that cannot tell. */
  usage?: AgentUsage | undefined;
};

export type OutputChecker = {
  /** #1338: the model behind the verdicts, which its usage events name. */
  readonly model: string;
  /** Aborting `signal` stops the call; it then rejects. Any failure rejects with an `OutputCheckerError`. */
  check(input: OutputCheckInput, options: { signal: AbortSignal }): Promise<OutputCheckVerdict>;
};

/**
 * The classifier did not answer with a verdict: its provider refused or failed, or answered something else. The
 * message carries the HTTP status at most, never what the provider said, which may quote the reply (ADR-0014).
 */
export class OutputCheckerError extends Error {
  override name = "OutputCheckerError";
  /**
   * #1338: what the call cost when the provider answered and was charged, but the answer was refused (a refusal, off
   * the schema): counts only (ADR-0014), for the caller to record.
   */
  usage?: AgentUsage | undefined;
}
