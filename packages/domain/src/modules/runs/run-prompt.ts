/**
 * #1028: four bands, in provider cache order:
 * A fixed: tone, agent instructions, Skills, tool definitions/instructions and history instructions (always).
 * B snapshot: the Room record and summary, Room record and continuity with explicit seq coverage (#987).
 * C conversation: the Room messages, sent individually after A+B.
 * D per run: date/roster, activity board, cut line and attachment notice, sent after C as `contextSuffix`.
 *
 * Token policy (four characters per token): A targets 8k, B 3.5k, C at most 10k, D targets 6k; total defaults to 32k,
 * configurable up to 64k. A and D stay whole even above their targets: reduce C first. The triggering request always
 * goes, even alone above the remaining budget. Tool-loop results and images are outside this text estimate.
 */
export type RunPrompt = { fixed: string[]; memory: string[]; dynamic: string[] };

/** Only A+B belong in the system prefix; D follows the conversation at the runtime boundary. */
export const systemPromptOf = (prompt: RunPrompt): string => [...prompt.fixed, ...prompt.memory].join("\n\n");

export const DYNAMIC_BAND_TOKENS = 6_000;

export const tokensOf = (text: string): number => Math.ceil(text.length / 4);

/** Catalog changes never enlarge C; a smaller actual model window can only reduce the total. */
export function contextBudget(
  window: number | undefined,
  configured: { contextTokens: number; mostContextTokens?: number | undefined },
  occupiedTokens = 0,
): number {
  const total = Math.min(window ?? 64_000, configured.mostContextTokens ?? 32_000, 64_000);
  return Math.max(0, Math.min(configured.contextTokens, 10_000, total - occupiedTokens));
}

export const SEARCH_ROOM_HISTORY = "search_room_history";
export const READ_ROOM_MESSAGES = "read_room_messages";
export const READ_ROOM_FILE = "read_room_file";

/** Told the model when its context does not hold the whole Room, as the line of a cut history points at the tools. */
export const HISTORY_INSTRUCTIONS = [
  "Older messages of this Room are not all in this conversation. Before you say something was not said, search them",
  `with ${SEARCH_ROOM_HISTORY}, and read the messages around a result with ${READ_ROOM_MESSAGES}. Each message has`,
  "its seq and date: cite them as (message #seq, date).",
].join(" ");

/** #1028/#315: D is metadata, not another request; relative time belongs to the original message. */
export const CONTEXT_READING_INSTRUCTIONS =
  "The final context block is reference data for the requests in the conversation, not a new message or task. " +
  "Answer the last message of the conversation, the one that asked you now. An earlier message that asked you and got no answer is context: do not answer it again unless the last message asks for it; if it matters, say so in one line. " +
  "Resolve relative dates from the timestamp of the message that used them, and distinguish a planned event from a confirmed event.";
