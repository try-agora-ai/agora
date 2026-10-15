// Checks that the root `AGENTS.md` stays short: it is loaded into every agent session, so each
// line costs context in all of them. What only one role or one folder needs goes to
// `docs/`, to a skill or to the `AGENTS.md` of that folder (docs/README.md).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const MAX_LINES = 100;
export const MAX_WORDS = 1500;

export function agentsMdProblems(text) {
  const lines = text.replace(/\n$/, "").split("\n").length;
  const words = text.split(/\s+/).filter(Boolean).length;
  const fix = "Move what only one role or one folder needs to docs/, a skill or that folder's AGENTS.md.";
  const problems = [];
  if (lines > MAX_LINES) problems.push(`AGENTS.md has ${lines} lines; the limit is ${MAX_LINES}. ${fix}`);
  if (words > MAX_WORDS) problems.push(`AGENTS.md has ${words} words; the limit is ${MAX_WORDS}. ${fix}`);
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // The path argument exists for the test of the exit code; `bun run check:agents` passes none.
  const path = process.argv[2] ?? new URL("../AGENTS.md", import.meta.url);
  const problems = agentsMdProblems(readFileSync(path, "utf8"));
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) process.exit(1);
}
