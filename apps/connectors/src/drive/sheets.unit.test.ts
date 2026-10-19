import { expect, it } from "vitest";
import { csvOf, underTab } from "./sheets.ts";

// fails if: a value with a separator, a quote or a line break moves into another column, or splits a row, when the
// Core reads the tab as CSV
it.each([
  {
    name: "plain values",
    rows: [
      ["City", "Manager"],
      ["Lisbon", "Ana"],
    ],
    want: "City,Manager\nLisbon,Ana\n",
  },
  { name: "a comma", rows: [["Item"], ["Rice, beans"]], want: 'Item\n"Rice, beans"\n' },
  { name: "a semicolon", rows: [["Item"], ["a;b"]], want: 'Item\n"a;b"\n' },
  { name: "a tab", rows: [["Item"], ["a\tb"]], want: 'Item\n"a\tb"\n' },
  { name: "a quote", rows: [["Item"], ['say "hi"']], want: 'Item\n"say ""hi"""\n' },
  { name: "a line break", rows: [["Item"], ["one\ntwo"]], want: 'Item\n"one\ntwo"\n' },
  { name: "a short row", rows: [["A", "B", "C"], ["1"]], want: "A,B,C\n1\n" },
])("a tab as CSV: $name", ({ rows, want }) => {
  expect(csvOf(rows)).toBe(want);
});

// fails if: the tab's sections lose the tab's name, or its header passes the 96 bytes the Core keeps a table's prefix to
it.each([
  {
    name: "the tab's name before the header",
    tab: "Budget",
    prefix: "Item | Amount",
    want: "Budget: Item | Amount",
  },
  {
    name: "a long header cut to 96 bytes, on a character",
    tab: "Orçamento",
    prefix: `${"é".repeat(60)}`,
    want: `Orçamento: ${"é".repeat(40)}…`,
  },
])("a tab's sections: $name", ({ tab, prefix, want }) => {
  const sections = underTab(tab, [
    { level: 1, prefix },
    { level: 2, content: "Item: Rice" },
  ]);

  expect(sections).toEqual([
    { level: 1, prefix: want },
    { level: 2, content: "Item: Rice" },
  ]);
  expect(Buffer.byteLength(sections[0]?.prefix ?? "")).toBeLessThanOrEqual(96);
});
