// #1043 (voice latency): a reply as an agent says it in a call. Short is the point: a spoken reply is heard at about 14
// characters a second, so the cap keeps one turn under some 20 s however long the written reply was.

/** The most characters an agent says in one turn; the reply is cut at the end of the last sentence that fits. */
const MAX_SPOKEN_CHARS = 300;

/** Emoji and what composes them (variation selectors, joiners, skin tones, flags): nothing to read aloud. */
const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}|[\u{1F3FB}-\u{1F3FF}]|\u200D|\uFE0E|\uFE0F/gu;

/** A reply as it sounds: no markdown, citation marks, links or emoji; capped at a sentence's end. */
export function toSpokenText(text: string): string {
  const plain = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\[(\d+)\]/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(EMOJI, "")
    .replace(/[*_`#>]+/g, "")
    .replace(/^\s*[-•]\s+/gm, "")
    .replace(/\s+/g, " ")
    // What an emoji or a link left before a punctuation mark.
    .replace(/\s+([.,!?;:])/g, "$1")
    .trim();
  return capped(plain);
}

function capped(text: string): string {
  if (text.length <= MAX_SPOKEN_CHARS) return text;
  let kept = "";
  for (const sentence of sentencesOf(text)) {
    const next = kept === "" ? sentence : `${kept} ${sentence}`;
    if (next.length > MAX_SPOKEN_CHARS) break;
    kept = next;
  }
  if (kept !== "") return kept;
  // A first sentence longer than the cap: cut at the last word that fits.
  const head = text.slice(0, MAX_SPOKEN_CHARS + 1);
  const space = head.lastIndexOf(" ");
  return (space > 0 ? head.slice(0, space) : head.slice(0, MAX_SPOKEN_CHARS)).trim();
}

/**
 * The sentences of a spoken text, in order: split after a full stop, question or exclamation mark followed by a space,
 * so "3.5" stays whole. Each is synthesized in turn, and the first sounds while the next is made.
 */
export function sentencesOf(text: string): string[] {
  return text
    .split(/(?<=[.!?…])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== "");
}
