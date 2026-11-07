/**
 * #984: a run's system prompt in parts, in the order the provider's prompt cache rewards: a provider bills the longest
 * prefix it already saw at a discount, so what is the same from run to run goes first (`fixed`: the tone, the agent's
 * instructions, its Skills, the instructions of its tools), then the Room's memory (`memory`: the slot of its index and
 * its summary, empty until they exist), and last what changes with each run (`dynamic`: the date and who is in the
 * Room, the activity board, the line of a cut history).
 */
export type RunPrompt = { fixed: string[]; memory: string[]; dynamic: string[] };

export const systemPromptOf = (prompt: RunPrompt): string =>
  [...prompt.fixed, ...prompt.memory, ...prompt.dynamic].join("\n\n");

/**
 * #984: the share of the model's window the conversation may take. The rest holds the instructions, the results of the
 * tools across the run's steps and the reply, and the estimate of four characters a token undercounts Portuguese and
 * code. A starting value, to calibrate.
 */
const WINDOW_SHARE = 8;

/**
 * #984: the tokens of the conversation a run sends: an eighth of the model's window, below `mostContextTokens` when it
 * is set, as cost grows with every token of each call; `contextTokens` for a model whose window is unknown.
 */
export function contextBudget(
  window: number | undefined,
  configured: { contextTokens: number; mostContextTokens?: number | undefined },
): number {
  if (window === undefined) return configured.contextTokens;
  const share = Math.floor(window / WINDOW_SHARE);
  return configured.mostContextTokens === undefined ? share : Math.min(share, configured.mostContextTokens);
}
