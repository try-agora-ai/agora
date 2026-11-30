// #1402 (P9, ADR-0064): what keeps text from another app inside the label the run gives it. A server cannot open or
// close a tag of the run in any disguise a reader would still take for it: upper case, spaces, invisible or format
// characters, combining marks, full-width forms, letters of another script that look Latin, another slash, or a hyphen
// or space for the underscore.

/** The tags the run labels text with, by their words; a tag of the same name inside a label could end it or forge one. */
const RUN_TAGS = [
  ["tool", "result"],
  ["run", "reply"],
  ["room", "snapshot"],
  ["decline", "reason"],
  ["attachment"],
  ["message"],
  ["chunk"],
  ["skill"],
  ["file"],
];

/**
 * After a `<`, once folded: spaces around an optional `/`, then a tag of the run as a whole word, its words apart by an
 * underscore as the run writes them, or a hyphen or spaces; run together (`toolresult`) they are another name.
 */
const TAG_START = new RegExp(
  `^\\s*/?\\s*(?:${RUN_TAGS.map((words) => words.join("[\\s_-]+")).join("|")})(?![a-z0-9_])`,
);

/** What may stand between the words of a tag's name; it does not use up the probe. */
const BETWEEN_WORDS = /[\s_-]/u;

/** A `<` in any form NFKD folds to it: the ASCII one, the full-width and the small one. */
const BRACKETS = new Set(["<", "\u{FF1C}", "\u{FE64}"]);

/** Bidirectional controls and Unicode tag characters: they hide or reorder what a person or the model reads. */
const HIDDEN = /[\u{061C}\u{200E}\u{200F}\u{202A}-\u{202E}\u{2066}-\u{2069}\u{E0000}-\u{E007F}]/gu;

/** What a reader does not see as a letter: format characters, combining marks and the Mongolian vowel separator. */
const UNSEEN_ALL = /[\p{Cf}\p{Mn}\p{Me}\u{180E}]/gu;

/** Slashes NFKC leaves as they are, which still read as one. */
const SLASHES = /[\u{2215}\u{2044}\u{29F8}]/gu;

/** What may come between a `<` and a tag's name, however long: spaces, unseen characters and a slash in any form. */
const BEFORE_NAME = /[\s/\u{FF0F}\u{2215}\u{2044}\u{29F8}]/u;

/**
 * Cyrillic and Greek letters that look like the Latin ones of the run's tags, folded to them. Only the probe after a
 * `<` is folded, to tell a tag; the text keeps its letters.
 */
const LOOKALIKES: Record<string, string> = {
  а: "a",
  с: "c",
  е: "e",
  һ: "h",
  і: "i",
  ј: "j",
  к: "k",
  м: "m",
  н: "h",
  о: "o",
  р: "p",
  ѕ: "s",
  т: "t",
  у: "y",
  х: "x",
  α: "a",
  ε: "e",
  ι: "i",
  κ: "k",
  ο: "o",
  ρ: "p",
  τ: "t",
  υ: "u",
  ν: "v",
};
const LOOKALIKE = new RegExp(`[${Object.keys(LOOKALIKES).join("")}]`, "gu");

/** How many seen characters of a name, after what comes before it, are enough to tell a tag of the run. */
const NAME_LENGTH = 32;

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

/**
 * Whether a tag of the run starts at `start` of `text`. #1402: however many spaces, slashes or unseen characters come
 * before the name, and however many unseen ones are inside it, the probe holds the first seen characters of the name.
 */
function opensRunTag(text: string, start: number): boolean {
  let end = start;
  let seen = 0;
  let inName = false;
  while (end < text.length && seen < NAME_LENGTH) {
    // By code point: an unseen character beyond the first plane is one character, not two halves that count.
    const raw = String.fromCodePoint(text.codePointAt(end) ?? 0);
    end += raw.length;
    // Classified as the probe reads it, folded: a full-width `＿` is a separator there too.
    const char = raw.normalize("NFKD").replace(UNSEEN_ALL, "").replace(SLASHES, "/");
    if (char === "") continue;
    if (!inName && BEFORE_NAME.test(char)) continue;
    if (inName && BETWEEN_WORDS.test(char)) continue;
    inName = true;
    seen++;
  }
  const probe = text
    .slice(start, end)
    // NFKD, so a mark composed onto a letter comes apart from it and goes with the unseen ones.
    .normalize("NFKD")
    .replace(UNSEEN_ALL, "")
    .replace(SLASHES, "/")
    .toLowerCase()
    .replace(LOOKALIKE, (letter) => LOOKALIKES[letter] ?? letter);
  return TAG_START.test(probe);
}
