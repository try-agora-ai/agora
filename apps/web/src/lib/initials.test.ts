import { expect, it } from "vitest";
import { initialsOf } from "./initials.ts";

// fails if: a one-word name shows a single letter, where the design draws two ("Acme" → "AC"), or a longer name
// shows more than the first letters of its first two words
it.each([
  ["Ada Lovelace", "AL"],
  ["Ana  Maria Souza", "AM"],
  ["Acme", "AC"],
  ["acme", "AC"],
  ["X", "X"],
  ["  Acme  ", "AC"],
])("the initials of %j are %j", (name, initials) => {
  expect(initialsOf(name)).toBe(initials);
});
