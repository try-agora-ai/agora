import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { agentsMdProblems, MAX_LINES, MAX_WORDS } from "./check-agents-md.mjs";

test("the limits are the ones agreed with the founder", () => {
  assert.equal(MAX_LINES, 100);
  assert.equal(MAX_WORDS, 1500);
});

test("the command exits with 1 over the limit and with 0 within it", () => {
  const script = fileURLToPath(new URL("./check-agents-md.mjs", import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), "check-agents-"));
  try {
    const over = join(dir, "over.md");
    const within = join(dir, "within.md");
    writeFileSync(over, Array.from({ length: 101 }, () => "word").join("\n"));
    writeFileSync(within, Array.from({ length: 100 }, () => "word").join("\n"));
    const failed = spawnSync(process.execPath, [script, over], { encoding: "utf8" });
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /101 lines; the limit is 100/);
    assert.equal(spawnSync(process.execPath, [script, within], { encoding: "utf8" }).status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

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

test("bun run verify runs the check", () => {
  const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(scripts["check:agents"], "node scripts/check-agents-md.mjs");
  assert.match(scripts.verify, /node scripts\/verify\.mjs$/);
  assert.match(readFileSync(new URL("./verify.mjs", import.meta.url), "utf8"), /"check:agents"/);
});
