import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { nodeVersionProblem } from "./check-node.mjs";

test("the .nvmrc version passes, on any minor and with or without the v", () => {
  assert.equal(nodeVersionProblem("24\n", "24.18.0"), undefined);
  assert.equal(nodeVersionProblem("v24.3.0", "v24.0.0"), undefined);
});

test("another Node version returns the message with the expected one and the one in use", () => {
  for (const current of ["18.19.1", "22.22.2", "26.0.0"]) {
    const problem = nodeVersionProblem("24\n", current);
    assert.match(problem, /Node\.js 24/);
    assert.ok(problem.includes(current), problem);
  }
});

test(".nvmrc without a number is reported instead of passing silently", () => {
  assert.match(nodeVersionProblem("lts/*", "24.18.0"), /\.nvmrc does not contain/);
});

test("bun run verify and bun run dev check the Node version before anything else", () => {
  const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.match(scripts.verify, /^bun run check:node && /);
  assert.match(scripts.dev, /^bun run check:node && /);
  assert.equal(scripts["check:node"], "node scripts/check-node.mjs");
});
