import { expect, it } from "vitest";
import { sentencesOf, toSpokenText } from "./spoken-text.ts";

// #1043 (voice latency): a reply as it is spoken in a call: no markdown, links or emoji, and short, cut at the end of a
// sentence; and split into sentences, so the first one sounds while the next is synthesized.

// fails if: markup, a citation mark, a link or an emoji is read aloud
it.each([
  ["**Friday**, see [the plan](https://x.test/p) [1]", "Friday, see the plan"],
  ["Done ✅ 🎉 see you", "Done see you"],
  ["- one\n- two", "one two"],
  ["👍", ""],
  ["Olá! Tudo certo 🙂.", "Olá! Tudo certo."],
])("%j is spoken as %j", (text, spoken) => {
  expect(toSpokenText(text)).toBe(spoken);
});

// fails if: a long reply is read whole, or cut in the middle of a sentence
it("a reply longer than the cap is cut at the end of the last sentence that fits", () => {
  const sentence = "This sentence has exactly fifty characters in it. ";
  const text = sentence.repeat(8).trim();

  const spoken = toSpokenText(text);

  expect(spoken).toBe(sentence.repeat(6).trim());
  expect(spoken.length).toBe(299);
});

// fails if: a long text with no sentence end is not capped
it("a long reply with no sentence end is cut at a word, under the cap", () => {
  const spoken = toSpokenText("word ".repeat(100));

  expect(spoken.length).toBeLessThanOrEqual(300);
  expect(spoken.endsWith("word")).toBe(true);
});

// fails if: the sentences lose text, or a decimal or an abbreviation splits a sentence
it.each([
  ["One. Two? Three!", ["One.", "Two?", "Three!"]],
  ["It costs 3.5 million. Ok", ["It costs 3.5 million.", "Ok"]],
  ["No end", ["No end"]],
  ["", []],
])("%j is said in the sentences %j", (text, sentences) => {
  expect(sentencesOf(text)).toEqual(sentences);
});
