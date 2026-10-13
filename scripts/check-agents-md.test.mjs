import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { agentsMdProblems, MAX_LINES, MAX_WORDS } from "./check-agents-md.mjs";

test("a file at both limits passes", () => {
  const text = `${Array.from({ length: MAX_LINES }, () => "word").join("\n")}\n`;
  assert.deepEqual(agentsMdProblems(text), []);
  assert.deepEqual(agentsMdProblems(Array.from({ length: MAX_WORDS }, () => "word").join(" ")), []);
});

test("one line over the limit is reported with the count and the limit", () => {
  const text = Array.from({ length: MAX_LINES + 1 }, () => "word").join("\n");
  const problems = agentsMdProblems(text);
  assert.equal(problems.length, 1);
  assert.match(problems[0], new RegExp(`${MAX_LINES + 1} lines; the limit is ${MAX_LINES}`));
});

test("a long paragraph does not hide behind the line count", () => {
  const text = Array.from({ length: MAX_WORDS + 1 }, () => "word").join(" ");
  const problems = agentsMdProblems(text);
  assert.equal(problems.length, 1);
  assert.match(problems[0], new RegExp(`${MAX_WORDS + 1} words; the limit is ${MAX_WORDS}`));
});

test("the AGENTS.md of the repository is within the limits", () => {
  assert.deepEqual(agentsMdProblems(readFileSync(new URL("../AGENTS.md", import.meta.url), "utf8")), []);
});

test("pnpm verify runs the check", () => {
  const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(scripts["check:agents"], "node scripts/check-agents-md.mjs");
  assert.match(scripts.verify, /pnpm check:agents/);
});
