/**
 * #1043 (voice latency), #1217: the sentences of a spoken reply, in order: split after a full stop, question or
 * exclamation mark followed by a space, so "3.5" stays whole. Each is synthesized in turn, and the first sounds while
 * the next is made.
 */
export function sentencesOf(text: string): string[] {
  return text
    .split(/(?<=[.!?…])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== "");
}
