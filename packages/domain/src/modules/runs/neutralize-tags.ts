// #1402 (P9, ADR-0064): what keeps text from another app inside the label the run gives it. A server cannot open or
// close a tag of the run in any disguise: upper case, spaces, invisible characters or full-width forms.

/** The tags the run labels text with; a tag of the same name inside a label could end it or forge another. */
const RUN_TAGS = ["tool_result", "run_reply", "room_snapshot", "attachment", "message", "chunk", "skill", "file"];

/** After a `<`: spaces around an optional `/`, then a tag of the run as a whole word. */
const TAG_START = new RegExp(`^\\s*/?\\s*(?:${RUN_TAGS.join("|")})(?![a-z0-9_])`);

/** A `<` in any form NFKC folds to it: the ASCII one, the full-width and the small one. */
const BRACKETS = new Set(["<", "\u{FF1C}", "\u{FE64}"]);

/** Bidirectional controls and Unicode tag characters: they hide or reorder what a person or the model reads. */
const HIDDEN = /[\u{061C}\u{200E}\u{200F}\u{202A}-\u{202E}\u{2066}-\u{2069}\u{E0000}-\u{E007F}]/gu;

/** Invisible characters a tag may carry inside it and still read as one. */
const INVISIBLE = /[\u{00AD}\u{180E}\u{200B}-\u{200D}\u{2060}\u{FEFF}]|\u{034F}/gu;

/** What may come between a `<` and a tag's name, however long: spaces, invisible characters and a `/` in any form. */
const BEFORE_NAME = /[\s\u{00AD}\u{180E}\u{200B}-\u{200D}\u{2060}\u{FEFF}/\u{FF0F}]|\u{034F}/u;

/** How much of a name, after what comes before it, is enough to tell a tag of the run, invisibles inside included. */
const NAME_LENGTH = 64;

/**
 * `text` with the bidirectional controls and Unicode tag characters removed, and every opening or closing tag of the
 * run broken by a `\` after its `<`, which becomes the ASCII one. Everything else is left as it was.
 */
export function neutralizeTags(text: string): string {
  const visible = text.replace(HIDDEN, "");
  let out = "";
  for (let index = 0; index < visible.length; index++) {
    const char = visible.charAt(index);
    if (BRACKETS.has(char) && opensRunTag(visible, index + 1)) out += "<\\";
    else out += char;
  }
  return out;
}

/** Whether a tag of the run starts at `start` of `text`: #1402, however many spaces or invisibles come first. */
function opensRunTag(text: string, start: number): boolean {
  let end = start;
  while (end < text.length && BEFORE_NAME.test(text.charAt(end))) end++;
  const probe = text.slice(start, end + NAME_LENGTH);
  return TAG_START.test(probe.normalize("NFKC").replace(INVISIBLE, "").toLowerCase());
}
