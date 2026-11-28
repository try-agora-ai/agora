// #1402 (P9, ADR-0064): what keeps text from another app inside the label the run gives it. A server cannot open or
// close a tag of the run in any disguise: upper case, spaces, invisible characters or full-width forms.

/** The tags the run labels text with; a tag of the same name inside a label could end it or forge another. */
const RUN_TAGS = ["tool_result", "run_reply", "room_snapshot", "attachment", "message", "chunk", "skill", "file"];

/** After a `<`: spaces around an optional `/`, then a tag of the run as a whole word. */
const TAG_START = new RegExp(`^\\s*/?\\s*(?:${RUN_TAGS.join("|")})(?![a-z0-9_])`);

/** A `<` in any form NFKC folds to it: the ASCII one, the full-width and the small one. */
const BRACKETS = new Set(["<", "＜", "﹤"]);

/** Bidirectional controls and Unicode tag characters: they hide or reorder what a person or the model reads. */
const HIDDEN = /[؜‎‏‪-‮⁦-⁩]|\uDB40[\uDC00-\uDC7F]/g;

/** Invisible characters a tag may carry inside it and still read as one. */
const INVISIBLE = /[­͏᠎​-‍⁠﻿]/g;

/** How much after a `<` is enough to tell a tag of the run, spaces and invisibles included. */
const PROBE_LENGTH = 64;

/**
 * `text` with the bidirectional controls and Unicode tag characters removed, and every opening or closing tag of the
 * run broken by a `\` after its `<`, which becomes the ASCII one. Everything else is left as it was.
 */
export function neutralizeTags(text: string): string {
  const visible = text.replace(HIDDEN, "");
  let out = "";
  for (let index = 0; index < visible.length; index++) {
    const char = visible.charAt(index);
    if (BRACKETS.has(char) && opensRunTag(visible.slice(index + 1, index + 1 + PROBE_LENGTH))) out += "<\\";
    else out += char;
  }
  return out;
}

function opensRunTag(after: string): boolean {
  return TAG_START.test(after.normalize("NFKC").replace(INVISIBLE, "").toLowerCase());
}
