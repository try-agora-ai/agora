import { expect, it } from "vitest";
import { matchSpeaker } from "./speaker-names.ts";

const members = [
  { userId: "u1", name: "Gabriel Marcolino" },
  { userId: "u2", name: "Ana Souza" },
  { userId: "u3", name: "Ana Lima" },
];

// fails if: a speaker is taken for the wrong person, or a clear match is missed
it.each<[string, string | undefined]>([
  ["Gabriel Marcolino", "u1"],
  ["gabriel  marcolíno", "u1"],
  ["Gabriel", "u1"],
  ["Ana", undefined],
  ["Ana Lima", "u3"],
  ["Visitor 42", undefined],
])("%s → %s", (speaker, expected) => {
  expect(matchSpeaker(speaker, members)).toBe(expected);
});
