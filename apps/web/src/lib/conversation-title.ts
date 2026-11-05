// The limit of `ConversationTitle` in the contract, the ellipsis included.
const MAX_TITLE = 80;

/**
 * #801: the title of a new conversation, without calling the model (the generated one is P9): the first line of the
 * first message, cut at a word when one ends close enough; a message of files only is named by its first file.
 */
export function conversationTitleOf(text: string, firstFile?: string): string | undefined {
  const firstLine = text.split("\n").find((line) => line.trim() !== "");
  const whole = (firstLine ?? firstFile ?? "").trim().replace(/\s+/g, " ");
  if (whole === "") return undefined;
  if (whole.length <= MAX_TITLE) return whole;
  const space = whole.slice(0, MAX_TITLE).lastIndexOf(" ");
  return `${whole.slice(0, space >= MAX_TITLE / 2 ? space : MAX_TITLE - 1).trimEnd()}…`;
}
