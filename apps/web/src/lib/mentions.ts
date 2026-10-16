/** Someone who can be mentioned in the Room (#17): an agent of the Room not archived, or a person of it. */
export type MentionTarget = { type: "agent" | "user"; id: string; name: string };

/**
 * A mention in the draft: who, and where its `@Name` sits in the text. `list`: chosen from the list, a single piece
 * that goes away whole. `typed`: written by hand and resolved, which an edit turns back into text.
 */
type DraftMention = { type: "agent" | "user"; id: string; start: number; end: number; origin: "list" | "typed" };

/** The message being written: the text and the mentions in it. The text alone never decides who is mentioned. */
export type Draft = { text: string; mentions: DraftMention[] };

export const emptyDraft: Draft = { text: "", mentions: [] };

// A character that ends a name written by hand: anything but a letter, a digit, "_" or "-".
const WORD = /[\p{L}\p{N}_-]/u;
// The longest @query the list follows; a longer one is not a name being looked for.
const MAX_QUERY = 40;

const inside = (mentions: DraftMention[], index: number) => mentions.some((m) => index >= m.start && index < m.end);
const startsWord = (text: string, at: number) => at === 0 || !WORD.test(text.charAt(at - 1));

/**
 * The draft after the textarea changed to `next`. The change is the part between what both texts share at the start
 * and at the end. A chosen mention it touches goes away whole; a mention written by hand turns back into text.
 */
export function editDraft(draft: Draft, next: string): { draft: Draft; caret: number } {
  const old = draft.text;
  let prefix = 0;
  while (prefix < old.length && prefix < next.length && old[prefix] === next[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < old.length - prefix &&
    suffix < next.length - prefix &&
    old[old.length - 1 - suffix] === next[next.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  let start = prefix;
  let end = old.length - suffix;
  const inserted = next.slice(prefix, next.length - suffix);
  // A typed mention is undone by a change at its edges too: "@Atlas" grown into "@Atlasx" is no longer the name.
  // `resolveTyped` resolves it again when the name still ends a word, as in "@Atlas,".
  const touches = (m: DraftMention) =>
    m.origin === "typed"
      ? m.start <= end && m.end >= start
      : start === end
        ? m.start < start && start < m.end
        : m.start < end && m.end > start;
  // Widen the removal over every chosen mention it touches, until none is left half removed.
  for (let widened = true; widened; ) {
    widened = false;
    for (const m of draft.mentions) {
      if (m.origin === "list" && touches(m) && (m.start < start || m.end > end)) {
        start = Math.min(start, m.start);
        end = Math.max(end, m.end);
        widened = true;
      }
    }
  }
  const shift = inserted.length - (end - start);
  const mentions = draft.mentions.flatMap((m) => {
    if (touches(m)) return [];
    return m.start >= end ? [{ ...m, start: m.start + shift, end: m.end + shift }] : [m];
  });
  return { draft: { text: old.slice(0, start) + inserted + old.slice(end), mentions }, caret: start + inserted.length };
}

/** The `@query` being written right before the caret, outside any mention; `null` when there is none. */
export function mentionQuery(draft: Draft, caret: number): { at: number; query: string } | null {
  const at = draft.text.lastIndexOf("@", caret - 1);
  if (at === -1 || inside(draft.mentions, at) || !startsWord(draft.text, at)) return null;
  const query = draft.text.slice(at + 1, caret);
  if (query.length > MAX_QUERY || query.includes("\n") || draft.mentions.some((m) => m.start > at && m.start < caret)) {
    return null;
  }
  return { at, query };
}

/** Who the list offers for `query`: the start of the name or of a word in it, agents first, then people. */
export function filterCandidates(candidates: MentionTarget[], query: string): MentionTarget[] {
  const needle = query.toLowerCase();
  const matches = candidates.filter((candidate) => {
    const name = candidate.name.toLowerCase();
    return name.startsWith(needle) || name.split(/\s+/).some((word) => word.startsWith(needle));
  });
  return [...matches.filter((c) => c.type === "agent"), ...matches.filter((c) => c.type === "user")];
}

/** Replaces the `@query` from `at` to `caret` with the chosen mention and a space after it. */
export function insertMention(
  draft: Draft,
  at: number,
  caret: number,
  target: MentionTarget,
): { draft: Draft; caret: number } {
  const label = `@${target.name}`;
  const edited = editDraft(draft, `${draft.text.slice(0, at)}${label} ${draft.text.slice(caret)}`);
  const mention: DraftMention = { type: target.type, id: target.id, start: at, end: at + label.length, origin: "list" };
  const mentions = [...edited.draft.mentions, mention].sort((a, b) => a.start - b.start);
  return { draft: { text: edited.draft.text, mentions }, caret: at + label.length + 1 };
}

/**
 * Turns each `@Name` written by hand into a mention when exactly one candidate has that name, in any capitals, and
 * the word has ended (a space, a punctuation mark, the end of a line, or, when `final`, the end of the text). A name
 * with spaces counts whole: the longest name that fits wins, and while typing, a name the text may still grow into
 * waits. A partial name, a name nobody in the Room has, or one two candidates share stays text (#17).
 */
export function resolveTyped(draft: Draft, candidates: MentionTarget[], { final }: { final: boolean }): Draft {
  const { text } = draft;
  const lower = text.toLowerCase();
  const found: DraftMention[] = [];
  for (let at = text.indexOf("@"); at !== -1; at = text.indexOf("@", at + 1)) {
    if (inside(draft.mentions, at) || !startsWord(text, at)) continue;
    const rest = lower.slice(at + 1);
    const fits = candidates.filter((candidate) => {
      const name = candidate.name.toLowerCase();
      const after = at + 1 + name.length;
      if (!rest.startsWith(name)) return false;
      return after < text.length ? !WORD.test(text.charAt(after)) : final;
    });
    const longest = Math.max(0, ...fits.map((candidate) => candidate.name.length));
    const same = fits.filter((candidate) => candidate.name.length === longest);
    const target = same[0];
    if (same.length !== 1 || target === undefined) continue;
    const end = at + 1 + longest;
    // The text so far is the start of a longer name: the person may still be writing it.
    const mayGrow =
      !final &&
      candidates.some(
        (c) => c.name.length > longest && rest.length < c.name.length && c.name.toLowerCase().startsWith(rest),
      );
    if (mayGrow || draft.mentions.some((m) => m.start < end && m.end > at)) continue;
    found.push({ type: target.type, id: target.id, start: at, end, origin: "typed" });
  }
  if (found.length === 0) return draft;
  return { text, mentions: [...draft.mentions, ...found].sort((a, b) => a.start - b.start) };
}

/**
 * What the API receives: the text trimmed, each mention once in the order it first appears, and the place of each
 * one in the trimmed text.
 */
export function serializeDraft(draft: Draft): {
  text: string;
  mentions: Array<{ type: "agent" | "user"; id: string }>;
  mentionSpans: Array<{ start: number; end: number; type: "agent" | "user"; id: string }>;
} {
  const lead = draft.text.length - draft.text.trimStart().length;
  const text = draft.text.trim();
  const mentionSpans = [...draft.mentions]
    .sort((a, b) => a.start - b.start)
    .map((m) => ({ start: m.start - lead, end: m.end - lead, type: m.type, id: m.id }))
    .filter((span) => span.start >= 0 && span.end <= text.length);
  const mentions: Array<{ type: "agent" | "user"; id: string }> = [];
  for (const { type, id } of mentionSpans) {
    if (!mentions.some((m) => m.type === type && m.id === id)) mentions.push({ type, id });
  }
  return { text, mentions, mentionSpans };
}

/** A message the API refused, back in the composer with its mentions as chosen pieces. */
export function draftFromMessage(
  text: string,
  spans: Array<{ start: number; end: number; type: "agent" | "user"; id: string }>,
): Draft {
  return { text, mentions: spans.map((span) => ({ ...span, origin: "list" as const })) };
}
