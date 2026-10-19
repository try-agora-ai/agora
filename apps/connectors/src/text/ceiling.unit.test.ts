import { expect, it } from "vitest";
import { cutSections } from "./ceiling.ts";

// D2 of epic #2: about 2 MB of text per document; what passes the ceiling is cut, and the document says it was.

// fails if: the sections under the ceiling are touched, or the ones past it are kept, or a character is split
it("keeps the sections under the ceiling, cuts the one that crosses it at a character's boundary and drops the rest", () => {
  const sections = [
    { level: 0, content: "abcd" },
    { level: 1, prefix: "# é", content: "éé" },
    { level: 1, prefix: "# Next", content: "never kept" },
  ];

  // 4 bytes, then the prefix of 4 bytes ("é" is 2), then 3 more: one é of the two.
  expect(cutSections(sections, 11)).toEqual({
    sections: [
      { level: 0, content: "abcd" },
      { level: 1, prefix: "# é", content: "é" },
    ],
    cut: true,
  });
  expect(cutSections(sections, 1_000)).toEqual({ sections, cut: false });
});
