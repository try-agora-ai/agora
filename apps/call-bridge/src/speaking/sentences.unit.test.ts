import { expect, it } from "vitest";
import { sentencesOf } from "./sentences.ts";

// fails if: a reply is said as one block (the first sentence waits for the whole text), or a number is split
it("splits a reply into its sentences, keeping numbers whole", () => {
  expect(sentencesOf("It grew 3.5% this month. Want the table?  Sure! ")).toEqual([
    "It grew 3.5% this month.",
    "Want the table?",
    "Sure!",
  ]);
});

// fails if: the sentences lose text, or a decimal splits a sentence
it.each([
  ["One. Two? Three!", ["One.", "Two?", "Three!"]],
  ["It costs 3.5 million. Ok", ["It costs 3.5 million.", "Ok"]],
  ["No end", ["No end"]],
  ["", []],
])("%j is said in the sentences %j", (text, sentences) => {
  expect(sentencesOf(text)).toEqual(sentences);
});
