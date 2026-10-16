import { describe, expect, it } from "vitest";
import {
  type Draft,
  draftFromMessage,
  editDraft,
  filterCandidates,
  insertMention,
  type MentionTarget,
  mentionQuery,
  resolveTyped,
  serializeDraft,
} from "./mentions.ts";

const atlas: MentionTarget = { type: "agent", id: "agent_a", name: "Atlas" };
const nova: MentionTarget = { type: "agent", id: "agent_n", name: "Nova" };
const ana: MentionTarget = { type: "user", id: "user_a", name: "Ana" };
const anaLima: MentionTarget = { type: "user", id: "user_al", name: "Ana Lima" };
const maya: MentionTarget = { type: "user", id: "user_m", name: "Maya" };
const otherMaya: MentionTarget = { type: "user", id: "user_m2", name: "Maya" };

const text = (value: string): Draft => ({ text: value, mentions: [] });
const resolved = (draft: Draft) => draft.mentions.map((m) => [draft.text.slice(m.start, m.end), m.id]);

describe("choosing from the list", () => {
  // fails if: the chosen mention is not a part of the draft, or the query typed after @ stays in the text
  it("replaces @query with the mention and a space, and puts the caret after it", () => {
    const { draft, caret } = insertMention(text("hi @at"), 3, 6, atlas);
    expect(draft.text).toBe("hi @Atlas ");
    expect(resolved(draft)).toEqual([["@Atlas", "agent_a"]]);
    expect(caret).toBe(10);
  });

  // fails if: deleting one character of a chosen mention leaves part of it as text
  it("deleting a character of a chosen mention removes the whole mention", () => {
    const { draft } = insertMention(text("hi @"), 3, 4, atlas);
    const next = editDraft(draft, "hi @Atla ");
    expect(next.draft).toEqual({ text: "hi  ", mentions: [] });
    expect(next.caret).toBe(3);
  });

  // fails if: writing before a mention leaves it pointing at the wrong place
  it("text written before a mention moves it along", () => {
    const { draft } = insertMention(text("@"), 0, 1, atlas);
    const next = editDraft(draft, "so @Atlas ");
    expect(resolved(next.draft)).toEqual([["@Atlas", "agent_a"]]);
  });
});

describe("the @query before the caret", () => {
  // fails if: the list does not open after @, or opens inside a word such as an email
  it.each<[string, number, { at: number; query: string } | null]>([
    ["@", 1, { at: 0, query: "" }],
    ["hi @At", 6, { at: 3, query: "At" }],
    ["hi @Ana L", 9, { at: 3, query: "Ana L" }],
    ["ana@acme", 8, null],
    ["@At\nla", 6, null],
  ])("%j with the caret at %i", (value, caret, expected) => {
    expect(mentionQuery(text(value), caret)).toEqual(expected);
  });

  // fails if: the list offers people before agents, or filters on something other than the start of a name or word
  it("lists the matching agents first, then the people", () => {
    expect(filterCandidates([maya, atlas, anaLima, nova], "").map((c) => c.name)).toEqual([
      "Atlas",
      "Nova",
      "Maya",
      "Ana Lima",
    ]);
    expect(filterCandidates([maya, atlas, anaLima, nova], "li").map((c) => c.name)).toEqual(["Ana Lima"]);
    expect(filterCandidates([maya, atlas, anaLima, nova], "tla").map((c) => c.name)).toEqual([]);
  });
});

describe("a mention written by hand", () => {
  const room = [atlas, nova, ana, anaLima, maya];

  // fails if: an exact name, in any capitals, followed by the end of a word, does not become a mention
  it.each([
    ["@Atlas sum it up", "@Atlas"],
    ["@atlas sum it up", "@atlas"],
    ["ask @ATLAS, please", "@ATLAS"],
    ["hey @Maya\n", "@Maya"],
  ])("%j becomes a mention", (value, part) => {
    expect(resolved(resolveTyped(text(value), room, { final: false }))).toEqual([
      [part, room.find((c) => c.name.toLowerCase() === part.slice(1).toLowerCase())?.id],
    ]);
  });

  // fails if: a partial name, a name not in the Room or an ambiguous name becomes a mention
  it.each([
    ["@Atl sum it up", room],
    ["@Zed hi", room],
    ["@Maya hi", [maya, otherMaya]],
    ["mail@Atlas hi", room],
  ])("%j stays text", (value, candidates) => {
    expect(resolveTyped(text(value), candidates, { final: true }).mentions).toEqual([]);
  });

  // fails if: a name with a space resolves to the shorter name, or waits forever
  it("a name with a space counts whole", () => {
    expect(resolved(resolveTyped(text("@Ana Lima hi"), room, { final: false }))).toEqual([["@Ana Lima", "user_al"]]);
    expect(resolved(resolveTyped(text("@Ana hi"), room, { final: false }))).toEqual([["@Ana", "user_a"]]);
  });

  // fails if: "@Ana " is taken as Ana while the person may be writing "Ana Lima"
  it("while typing, a name that may still grow into a longer one waits; sending resolves it", () => {
    expect(resolveTyped(text("@Ana "), room, { final: false }).mentions).toEqual([]);
    expect(resolveTyped(text("@Ana L"), room, { final: false }).mentions).toEqual([]);
    expect(resolved(resolveTyped(text("@Ana "), room, { final: true }))).toEqual([["@Ana", "user_a"]]);
  });

  // fails if: a name at the very end resolves before the word is finished
  it("a name at the end of the text resolves only when sending", () => {
    expect(resolveTyped(text("ask @Atlas"), room, { final: false }).mentions).toEqual([]);
    expect(resolved(resolveTyped(text("ask @Atlas"), room, { final: true }))).toEqual([["@Atlas", "agent_a"]]);
  });

  // fails if: deleting a character of a resolved mention keeps it a mention
  it("deleting a character of a resolved mention undoes it and keeps the text", () => {
    const draft = resolveTyped(text("@Atlas hi"), room, { final: false });
    expect(editDraft(draft, "@Atla hi").draft).toEqual({ text: "@Atla hi", mentions: [] });
  });

  // fails if: a letter written right after a resolved name keeps the mention, so "@Atlasx" still mentions Atlas
  it("writing a letter at the end of a resolved name undoes it", () => {
    const typed = resolveTyped(text("@Atlas "), room, { final: false });
    const spaceGone = editDraft(typed, "@Atlas");
    const grown = editDraft(spaceGone.draft, "@Atlasx");
    const sent = serializeDraft(resolveTyped(grown.draft, room, { final: true }));
    expect(sent).toEqual({ text: "@Atlasx", mentions: [], mentionSpans: [] });
  });

  // fails if: a comma after the name, which still ends the word, drops the mention for good
  it("a punctuation mark after a resolved name keeps it a mention", () => {
    const typed = resolveTyped(text("@Atlas "), room, { final: false });
    const next = editDraft(editDraft(typed, "@Atlas").draft, "@Atlas,");
    expect(resolved(resolveTyped(next.draft, room, { final: false }))).toEqual([["@Atlas", "agent_a"]]);
  });
});

describe("sending", () => {
  // fails if: the positions are not in the trimmed text, or a mention repeated twice is listed twice
  it("trims the text, moves the positions with it, and lists each mention once, in order", () => {
    const first = insertMention(text("  @"), 2, 3, nova).draft;
    const second = insertMention(
      { ...first, text: `${first.text}and @` },
      first.text.length + 4,
      first.text.length + 5,
      atlas,
    ).draft;
    const third = insertMention(
      { ...second, text: `${second.text}@` },
      second.text.length,
      second.text.length + 1,
      nova,
    ).draft;
    expect(serializeDraft(third)).toEqual({
      text: "@Nova and @Atlas @Nova",
      mentions: [
        { type: "agent", id: "agent_n" },
        { type: "agent", id: "agent_a" },
      ],
      mentionSpans: [
        { start: 0, end: 5, type: "agent", id: "agent_n" },
        { start: 10, end: 16, type: "agent", id: "agent_a" },
        { start: 17, end: 22, type: "agent", id: "agent_n" },
      ],
    });
  });

  // fails if: a message given back loses its mentions
  it("a refused message comes back with its mentions", () => {
    const back = draftFromMessage("@Atlas hi", [{ start: 0, end: 6, type: "agent", id: "agent_a" }]);
    expect(resolved(back)).toEqual([["@Atlas", "agent_a"]]);
    expect(serializeDraft(back).mentions).toEqual([{ type: "agent", id: "agent_a" }]);
  });
});
