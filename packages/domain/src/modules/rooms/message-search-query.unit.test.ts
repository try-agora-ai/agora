import { describe, expect, it } from "vitest";
import { parseMessageSearch, searchesSomething, splitPrefix } from "./message-search-query.ts";

describe("parseMessageSearch", () => {
  // fails if: a filter stays in the text, or a word is taken for a filter
  it.each([
    ["launch plan", { text: "launch plan", from: [], in: [] }],
    ["from:ana launch", { text: "launch", from: ["ana"], in: [] }],
    ["from:@ana in:#weekly-sync", { text: "", from: ["ana"], in: ["weekly-sync"] }],
    ['from:"Ana Lima" budget', { text: "budget", from: ["Ana Lima"], in: [] }],
    ['in:"Product launch" "exact phrase"', { text: '"exact phrase"', from: [], in: ["Product launch"] }],
    ["is:agent report", { text: "report", from: [], in: [], authorType: "agent" }],
    ["IS:Person report", { text: "report", from: [], in: [], authorType: "user" }],
    ["is:robot report", { text: "is:robot report", from: [], in: [] }],
    ["from: launch", { text: "from: launch", from: [], in: [] }],
    ["email me at ana@from:x", { text: "email me at ana@from:x", from: [], in: [] }],
  ])("%s", (input, expected) => {
    expect(parseMessageSearch(input)).toEqual(expected);
  });

  // fails if: a date is read in local time, or an invalid one becomes a filter
  it("reads days in UTC and leaves an invalid one in the text", () => {
    expect(parseMessageSearch("after:2026-11-01 before:2026-11-13 x")).toEqual({
      text: "x",
      from: [],
      in: [],
      after: new Date("2026-11-01T00:00:00.000Z"),
      before: new Date("2026-11-13T00:00:00.000Z"),
    });
    expect(parseMessageSearch("on:2026-11-12")).toEqual({
      text: "",
      from: [],
      in: [],
      after: new Date("2026-11-12T00:00:00.000Z"),
      before: new Date("2026-11-13T00:00:00.000Z"),
    });
    expect(parseMessageSearch("after:2026-02-30 x").text).toBe("after:2026-02-30 x");
  });

  // fails if: a query with only a filter is taken for an empty one
  it("a filter alone searches something; spaces alone do not", () => {
    expect(searchesSomething(parseMessageSearch("from:ana"))).toBe(true);
    expect(searchesSomething(parseMessageSearch("   "))).toBe(false);
  });
});

describe("splitPrefix", () => {
  // fails if: a word with syntax becomes a prefix, or the last word is not searched as the start of one
  it.each([
    ["launc", { words: "", prefix: "launc", either: false }],
    ["product Launc", { words: "product", prefix: "launc", either: false }],
    ["friday or pag", { words: "friday", prefix: "pag", either: true }],
    ["or pag", { words: "", prefix: "pag", either: false }],
    ['"exact phrase"', { words: '"exact phrase"', prefix: undefined, either: false }],
    ["budget -draft", { words: "budget -draft", prefix: undefined, either: false }],
    ["40%", { words: "40%", prefix: undefined, either: false }],
    ["reunião", { words: "", prefix: "reunião", either: false }],
  ])("%s", (input, expected) => {
    expect(splitPrefix(input)).toEqual(expected);
  });
});
