import { describe, expect, it } from "vitest";
import { plainPreview } from "./plain-preview.ts";

// fails if: a preview of a message shows its Markdown syntax instead of the text a person reads
describe("plainPreview", () => {
  it.each([
    ["# Introducing AquaFlow 3\n## Made for farms", "Introducing AquaFlow 3 Made for farms"],
    ["This is **bold**, __strong__, *em* and _it_ and ~~gone~~", "This is bold, strong, em and it and gone"],
    ["- one\n- two\n* three\n+ four\n1. five\n2) six", "one two three four five six"],
    ["See [the docs](https://example.com/docs) and ![chart](https://x.test/c.png)", "See the docs and chart"],
    ["Run `bun test` now", "Run bun test now"],
    ["Code:\n```ts\nconst a = 1;\n```\ndone", "Code: const a = 1; done"],
    ["> quoted line\n>> nested", "quoted line nested"],
    ["Before\n\n---\n\nAfter", "Before After"],
    ["  spaced \t out\n\n\nlines  ", "spaced out lines"],
    ["Cut in the middle of **bold…", "Cut in the middle of bold…"],
    ["Plain text with a_snake_case name and 2 * 3 = 6", "Plain text with a_snake_case name and 2 * 3 = 6"],
    ["| a | b |\n| --- | --- |\n| 1 | 2 |", "a b 1 2"],
  ])("%j reads %j", (markdown, plain) => {
    expect(plainPreview(markdown)).toBe(plain);
  });
});
