// Checks patterns the linter has no rule for (ADR-0015):
//
// - a test turned off without `.skip`: `it.todo`, `test.skipIf(...)`, `describe.runIf(...)`, `it.fails`,
//   `test.fixme` (Playwright), `xit`, and the `skip` and `todo` options of node:test. Biome (`noSkippedTests`) only sees `.skip`;
// - a `catch` whose body is only a comment: Biome (`noEmptyBlockStatements`) accepts it, and the error is
//   swallowed all the same;
// - SQL built by concatenating or interpolating values (#22).
// - web tests coupled to CSS classes instead of observable state (#464).
//
// Usage: node scripts/check-code-patterns.mjs
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isInstalledSkillFile, readInstalledSkills } from "./installed-skills.mjs";
import { git, repoRoot } from "./pr-context.mjs";

const SOURCE_FILE = /\.(ts|tsx|js|jsx|mjs|cjs)$/;
const TEST_FILE = /\.(test|spec)\.(ts|tsx|js|jsx|mjs|cjs)$/;
/** Third-party code copied into the repository, and build output. */
const NOT_OURS = /^apps\/web\/src\/components\/ui\/|^apps\/meeting-gateway\/vendor\/|(^|\/)dist\//;
/** `experiments/` is outside the empty block rule (ADR-0015), and so outside its extension to `catch`. */
const EMPTY_BLOCK_EXEMPT = /^experiments\//;
/** The tests of the checks themselves carry these patterns as text, in the cases they feed to the check. */
const SELF_TESTS = ["scripts/check-code-patterns.test.mjs", "scripts/check-test-protection.test.mjs"];

const DISABLED_BY_MODIFIER =
  /(?<![\w.$])((?:it|test|describe|suite|bench)(?:\.\w+)*\.(todo|skipIf|runIf|fails|fixme))\b/g;
const DISABLED_BY_PREFIX = /(?<![\w.$])(xit|xtest|xdescribe)\s*\(/g;
const DISABLED_BY_OPTION = /(?<![\w.$])(?:it|test|describe|suite)\s*\([^\n]*\{[^}\n]*\b(skip|todo)\s*:/g;

const COMMENTS = String.raw`(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*`;
const CATCH_CLAUSE = new RegExp(String.raw`\bcatch\s*(?:\([^)]*\))?\s*\{(${COMMENTS})\}`, "g");
const CATCH_CALLBACK = new RegExp(
  String.raw`\.catch\(\s*(?:async\s*)?(?:\([^)]*\)|[\w$]+)\s*=>\s*\{(${COMMENTS})\}\s*\)`,
  "g",
);

const lineOf = (source, index) => source.slice(0, index).split("\n").length;

/** Class reads also catch assertions that store the class in a variable before comparing it. */
const CLASS_ASSERTION =
  /(?:\.\s*|\[\s*["'])(?:toHaveClass|className|classList|getElementsByClassName)\b|\.(?:getAttribute|toHaveAttribute)\(\s*["']class["']/g;
const DOM_SELECTOR = /\.(?:querySelector(?:All)?|closest|matches)(?:<[^>]*>)?\(\s*(["'`])((?:\\.|(?!\1)[\s\S])*?)\1/g;

/** A heading is on screen from the start, so `findByRole` resolves at once with the old text (#821). */
const HEADING_READ_AT_ONCE =
  /findByRole\(\s*["']heading["'](?:\s*,\s*\{(?![^}]*\bname\b)[^}]*\})?\s*\)\s*,?\s*\)\s*\.toHaveTextContent\b/g;

/**
 * `expect(await findByRole("heading")).toHaveTextContent(new)` reads the heading the screen already has, and the matcher
 * does not wait for it to change. Other roles stay out: an alert, for one, only appears with the answer (#824).
 * @param {string} path
 * @param {string} source
 */
export function findHeadingReadsAtOnce(path, source) {
  if (!path.startsWith("apps/web/") || !TEST_FILE.test(path)) return [];
  const code = withoutComments(source);
  return [...code.matchAll(HEADING_READ_AT_ONCE)].map(
    (match) =>
      `${path}:${lineOf(code, match.index)}: this reads the heading already on screen, and toHaveTextContent does not wait. Ask for the new text: findByRole("heading", { name: … }).`,
  );
}

/**
 * No class matcher is needed in web behavior tests, even when the expected class comes from a variable.
 * @param {string} path
 * @param {string} source
 */
export function findWebClassAssertions(path, source) {
  if (!path.startsWith("apps/web/") || !TEST_FILE.test(path)) return [];
  const code = withoutComments(source);
  const indices = [...code.matchAll(CLASS_ASSERTION)].map((match) => match.index);
  for (const match of code.matchAll(DOM_SELECTOR)) {
    const selector = match[2];
    // A dot in an attribute value (a URL, for example) is not a CSS class selector.
    if (/\[class\b/.test(selector) || /\.[\w!\\-]/.test(selector.replace(/\[[^\]]*\]/g, ""))) {
      indices.push(match.index);
    }
  }
  return indices
    .sort((a, b) => a - b)
    .map(
      (index) =>
        `${path}:${lineOf(code, index)}: CSS class assertions couple web tests to Tailwind utilities. ` +
        "Assert a state attribute or accessible name instead.",
    );
}

/** Blanks out comments, keeping every line break, so that a commented-out line is not reported. */
function withoutComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "))
    .split("\n")
    .map((line) => (line.trim().startsWith("//") ? "" : line))
    .join("\n");
}

const HOW_TO_FIX = {
  todo: "Write the test now, or leave it out and list the missing case in the pull request description.",
  fails:
    "A test that is expected to fail hides the day it starts passing for the wrong reason: assert the failure explicitly (expect(...).toThrow, a Result with ok: false).",
  conditional:
    "A test that runs only under a condition is skipped without anyone noticing: make the condition a requirement that fails loudly, or move the case to a suite that always meets it.",
  prefix: "Write the test with it/test/describe and let it run.",
};

/**
 * @param {string} path
 * @param {string} source
 * @returns {string[]} one message per test that is turned off
 */
export function findDisabledTests(path, source) {
  if (!TEST_FILE.test(path)) return [];
  const code = withoutComments(source);
  const problems = [];
  for (const match of code.matchAll(DISABLED_BY_MODIFIER)) {
    const how =
      match[2] === "todo" || match[2] === "fixme"
        ? HOW_TO_FIX.todo
        : match[2] === "fails"
          ? HOW_TO_FIX.fails
          : HOW_TO_FIX.conditional;
    problems.push({ index: match.index, text: `"${match[1]}" turns a test off or hides its result. ${how}` });
  }
  for (const match of code.matchAll(DISABLED_BY_PREFIX)) {
    problems.push({ index: match.index, text: `"${match[1]}" turns a test off. ${HOW_TO_FIX.prefix}` });
  }
  for (const match of code.matchAll(DISABLED_BY_OPTION)) {
    const how = match[1] === "todo" ? HOW_TO_FIX.todo : HOW_TO_FIX.conditional;
    problems.push({ index: match.index, text: `the "${match[1]}" option turns a test off. ${how}` });
  }
  return problems
    .sort((a, b) => a.index - b.index)
    .map(({ index, text }) => `${path}:${lineOf(source, index)}: ${text}`);
}

/**
 * @param {string} path
 * @param {string} source
 * @returns {string[]} one message per `catch` that only holds a comment
 */
export function findSilentCatches(path, source) {
  if (EMPTY_BLOCK_EXEMPT.test(path)) return [];
  const problems = [];
  for (const pattern of [CATCH_CLAUSE, CATCH_CALLBACK]) {
    for (const match of source.matchAll(pattern)) {
      // A body without even a comment is already reported by Biome.
      if (match[1].trim() === "") continue;
      problems.push({ index: match.index });
    }
  }
  return problems
    .sort((a, b) => a.index - b.index)
    .map(
      ({ index }) =>
        `${path}:${lineOf(source, index)}: this catch only holds a comment, so the error is swallowed. Handle it, ` +
        "return it as a Result, log it, or rethrow; a comment is not handling.",
    );
}

/**
 * Code that only runs against the test databases, and the spikes: their SQL builds names (a table list, a database
 * name), never values someone typed.
 */
const SQL_EXEMPT = /(^|\/)testing\/|^tests\/|^experiments\//;
// The text straight in the call, or as the `text` of the object pg also takes (`query({ text, values })`).
const SQL_TEMPLATE = /\.(?:query|execute)\(\s*(?:\{[^`]*?\btext\s*:\s*)?`([^`]*)`/g;
// What a plain template may put in SQL: a name, never a value. A constant of the code, or an identifier escaped by
// the driver (a name cannot be a parameter).
const SQL_NAME = /^\s*(?:[A-Z][A-Z0-9_]*|[\w$.]+\.escapeIdentifier\([\w$.]+\))\s*$/;
const interpolatesValue = (template) =>
  [...template.matchAll(/\$\{([^}]*)\}/g)].some((part) => !SQL_NAME.test(part[1]));
const SQL_CONCATENATION = /\.(?:query|execute)\(\s*(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|[\w$.]+)\s*\+/g;
// A string that starts a query, lower or upper case, joined to something with `+` wherever it is, so also when it is
// assigned to a name before the call. Capitalized words ("Select a Room") are text for people.
const SQL_LITERAL_CONCATENATION = /(?:"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)')\s*\+/g;
const STARTS_A_QUERY =
  /^\s*(?:(?:select|with)\s.*\bfrom\b|insert\s+into\b|update\s+\S+\s+set\b|delete\s+from\b|(?:SELECT|WITH)\s.*\bFROM\b|INSERT\s+INTO\b|UPDATE\s+\S+\s+SET\b|DELETE\s+FROM\b)/;
// `sql.raw` of a constant of the code (an upper-case name or a plain string) puts no value in the text.
const SQL_RAW = /\bsql\.raw\(\s*(?![A-Z][A-Z0-9_]*\s*\)|"[^"$`]*"\s*\)|'[^'$`]*'\s*\))/g;

/**
 * #22 (the founder's decision 3 on #8): the text of every query is parameterized, with only placeholders (`$1`) and
 * never a value, because the text reaches the telemetry. Drizzle's `sql` tag already turns each `${value}` into a
 * parameter; a plain template or a concatenation passed to `query`/`execute`, or `sql.raw` of anything but a
 * constant, puts the value in the text. Not covered, as a text read can tell: a template with a value assigned to a
 * name before the call, a text built by a function or `join`, and SQL that does not start with a query's keywords.
 *
 * @param {string} path
 * @param {string} source
 * @returns {string[]} one message per query built from values
 */
export function findBuiltSql(path, source) {
  if (TEST_FILE.test(path) || SQL_EXEMPT.test(path)) return [];
  const code = withoutComments(source);
  const problems = [];
  for (const match of code.matchAll(SQL_TEMPLATE)) {
    if (interpolatesValue(match[1])) problems.push(match.index);
  }
  for (const pattern of [SQL_CONCATENATION, SQL_RAW]) {
    for (const match of code.matchAll(pattern)) problems.push(match.index);
  }
  for (const match of code.matchAll(SQL_LITERAL_CONCATENATION)) {
    if (STARTS_A_QUERY.test(match[1] ?? match[2])) problems.push(match.index);
  }
  // One message per line: a concatenation inside the call is caught by two patterns.
  const lines = [...new Set(problems.map((index) => lineOf(source, index)))];
  return lines
    .sort((a, b) => a - b)
    .map(
      (line) =>
        `${path}:${line}: this SQL is built from values, which then reach the database and the ` +
        "telemetry inside the query's text. Use Drizzle's sql`` tag, or pass the values as parameters ($1, $2).",
    );
}

/** Our source files: not copied code, build output, the tests of the checks or an installed skill. */
export const isChecked = (path, installedSkills = []) =>
  SOURCE_FILE.test(path) &&
  !NOT_OURS.test(path) &&
  !SELF_TESTS.includes(path) &&
  !isInstalledSkillFile(path, installedSkills);

function main() {
  const installed = readInstalledSkills(repoRoot);
  const paths = git(["ls-files", "-co", "--exclude-standard"])
    .split("\n")
    .filter((path) => isChecked(path, installed));
  const problems = [];
  for (const path of paths) {
    let source;
    try {
      source = readFileSync(join(repoRoot, path), "utf8");
    } catch (error) {
      // Listed by git but deleted in the working tree: there is nothing to check.
      if (error.code === "ENOENT") continue;
      throw error;
    }
    problems.push(
      ...findDisabledTests(path, source),
      ...findSilentCatches(path, source),
      ...findBuiltSql(path, source),
      ...findWebClassAssertions(path, source),
      ...findHeadingReadsAtOnce(path, source),
    );
  }
  if (problems.length === 0) {
    console.log(
      `check:patterns: ${paths.length} file(s), no disabled test, no comment-only catch, no SQL built from values and no web class assertion`,
    );
    return 0;
  }
  console.error(problems.join("\n"));
  return 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(main());
}
