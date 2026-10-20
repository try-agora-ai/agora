import { expect, it } from "vitest";
import { sectionsOf } from "./sections.ts";

// #246: a file's text becomes the Core's flat list of sections, each with its level (ADR-0042).

// fails if: a heading does not open a section at its level, or the text around it is lost or misplaced
it.each([
  {
    name: "a text file is one section, whole",
    kind: "txt" as const,
    text: "# not a heading here\nplain text",
    want: [{ level: 0, content: "# not a heading here\nplain text" }],
  },
  {
    name: "Markdown headings open sections at their level",
    kind: "md" as const,
    text: "Intro\n# Plan\nFriday.\n## Risks\nRain.\n# Next\n",
    want: [
      { level: 0, content: "Intro" },
      { level: 1, prefix: "# Plan", content: "Friday." },
      { level: 2, prefix: "## Risks", content: "Rain." },
      { level: 1, prefix: "# Next", content: "" },
    ],
  },
  {
    name: "a hash inside a fenced code block is not a heading",
    kind: "md" as const,
    text: "# Setup\n```sh\n# install\nbun install\n```\nDone.",
    want: [{ level: 1, prefix: "# Setup", content: "```sh\n# install\nbun install\n```\nDone." }],
  },
  {
    name: "a hash without a space after it is text",
    kind: "md" as const,
    text: "#hashtag\n####### seven",
    want: [{ level: 0, content: "#hashtag\n####### seven" }],
  },
  {
    name: "an empty file has no sections",
    kind: "md" as const,
    text: "",
    want: [],
  },
])("$name", ({ kind, text, want }) => {
  expect(sectionsOf(kind, text)).toEqual(want);
});
