// Fails when a pull request deletes a test file, removes or disables test cases, or reduces the number of
// assertions in a test file, unless the description carries the line `Testes alterados: <motivo>`, visible
// on the pull request page and with a reason. Weakening a test to make it pass is a measured failure mode
// of coding agents (ADR-0015).
//
// Usage:
//   node scripts/check-test-protection.mjs [<pr-description-file>] [--base <ref>]
//   node scripts/check-test-protection.mjs            # in CI: reads GITHUB_EVENT_PATH
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  fileAt,
  git,
  isPromotion,
  mergeBase,
  readPrContext,
  reasonProblem,
  repoRoot,
  visibleText,
} from "./pr-context.mjs";

const TEST_FILE = /\.(test|spec)\.(ts|tsx|js|jsx|mjs|cjs)$/;
/** The line is Portuguese because pull request descriptions are written in Portuguese. It may be a list item. */
const JUSTIFICATION = /^[ \t]*(?:[-*+][ \t]+)?testes alterados:[ \t]*(.*)$/gim;

/** Modifiers that keep a test from running or from failing: a case written with one of them is not counted. */
export const DISABLING_MODIFIERS = ["todo", "skip", "skipIf", "runIf", "fails", "fixme"];
const TEST_CASE = /(?<![\w.$])(?:it|test)((?:\.\w+)*)\s*\(/g;
const ASSERTION = /(?<![\w.$])(?:expect(?:\.\w+)*|assert(?:\.\w+)*)\s*\(/g;

export const isTestFile = (path) => TEST_FILE.test(path);

/** Counts test cases and assertions, ignoring commented-out lines so that commenting a test out counts as removal. */
export function countTests(source) {
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");
  const cases = [...code.matchAll(TEST_CASE)].filter(
    ([, modifiers]) => !modifiers.split(".").some((modifier) => DISABLING_MODIFIERS.includes(modifier)),
  );
  return { cases: cases.length, assertions: (code.match(ASSERTION) ?? []).length };
}

/**
 * Reads the `Testes alterados:` line of the description. Only what is visible on the pull request page
 * counts: a line inside an HTML comment is ignored.
 *
 * @returns {{ reason?: string, problem?: string }} the reason, or why the line that was found is refused
 */
export function readJustification(body) {
  let problem;
  for (const match of visibleText(body).matchAll(JUSTIFICATION)) {
    const reason = match[1].trim();
    const refusal = reasonProblem(reason);
    if (!refusal) return { reason };
    problem ??= `The "Testes alterados:" line ${refusal}`;
  }
  return { problem };
}

/** The reason given in the description, or `undefined` when the line is missing, hidden or says too little. */
export const justification = (body) => readJustification(body).reason;

/**
 * @param {{ path: string, before: string | undefined, after: string | undefined, renamedFrom?: string }[]} changes
 *   `before` is the file on the base branch, `after` the file in the pull request (`undefined`: deleted).
 * @returns {string[]} one message per weakened test file
 */
export function findWeakenedTests(changes) {
  const problems = [];
  for (const { path, before, after, renamedFrom } of changes) {
    if (before === undefined) continue;
    const label = renamedFrom ? `${path} (renamed from ${renamedFrom})` : path;
    if (after === undefined) {
      problems.push(`${label}: test file deleted.`);
      continue;
    }
    const was = countTests(before);
    const is = countTests(after);
    if (is.cases < was.cases) problems.push(`${label}: test cases went from ${was.cases} to ${is.cases}.`);
    if (is.assertions < was.assertions) {
      problems.push(`${label}: assertions went from ${was.assertions} to ${is.assertions}.`);
    }
  }
  return problems;
}

/** Test files changed between `base` and the working tree, with the content on each side. */
function changedTestFiles(base) {
  const changes = [];
  for (const line of git(["diff", "--name-status", "-M", base]).split("\n").filter(Boolean)) {
    const [status, from, to] = line.split("\t");
    const path = to ?? from;
    const read = (file) => (existsSync(join(repoRoot, file)) ? readFileSync(join(repoRoot, file), "utf8") : undefined);
    if (status.startsWith("R")) {
      if (isTestFile(from)) changes.push({ path, renamedFrom: from, before: fileAt(base, from), after: read(to) });
    } else if (isTestFile(path) && (status === "M" || status === "D")) {
      changes.push({ path, before: fileAt(base, path), after: status === "D" ? undefined : read(path) });
    }
  }
  return changes;
}

function main(argv) {
  const context = readPrContext(argv, process.env);
  if (context.skip) {
    console.log(`check:test-protection: skipped, ${context.skip}`);
    return 0;
  }
  if (isPromotion(context)) {
    console.log("check:test-protection: skipped, development is being promoted to main and was checked on the way in");
    return 0;
  }
  const problems = findWeakenedTests(changedTestFiles(mergeBase(context.base, context.head)));
  if (problems.length === 0) {
    console.log("check:test-protection: no test file was deleted or weakened");
    return 0;
  }
  const { reason, problem } = readJustification(context.body);
  if (reason) {
    console.log(`check:test-protection: ${problems.length} change(s) accepted, justified by "${reason}"`);
    console.log(problems.join("\n"));
    return 0;
  }
  console.error(problems.join("\n"));
  if (problem) console.error(`\n${problem}`);
  console.error(
    "\nTests may not be deleted, disabled or weakened to make a change pass. Restore them, or, if the removal is " +
      'intended, add this line to the pull request description, outside any HTML comment: "Testes alterados: ' +
      '<motivo>", with a reason of at least three words.',
  );
  return 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
