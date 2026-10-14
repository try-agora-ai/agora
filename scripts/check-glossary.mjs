// Searches the repository's text and code for the synonyms that `docs/GLOSSARY.md` says not to use.
// Only the synonyms written between backticks in the last column of the glossary table are searched
// ("machine-checked"); the ones without backticks are only guidance for reviewers.
//
// With `--strict`, exits with 1 when it finds any: that is how the `check:glossary` script in package.json
// calls it, so a forbidden synonym fails `pnpm verify` and CI. Without the flag, it only warns.
//
// Escape hatch, meant to be rare: a `glossary-ignore: <reason>` comment on the same line. Without a reason
// it does not count.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const GLOSSARY = "docs/GLOSSARY.md";
const SYNONYMS_COLUMN = "sinônimos a não usar";

/** Checked files: documentation, skills, architecture model and our own source code. */
const INCLUDED = [
  /^AGENTS\.md$/,
  /^README\.md$/,
  /^\.agents\/.+\.md$/,
  /^\.github\/.+\.md$/,
  /^docs\/.+\.md$/,
  /^architecture\/.+\.(c4|md)$/,
  /^(apps|packages|rust)\/.+\.(md|ts|tsx|rs)$/,
];
const EXCLUDED = [/^docs\/GLOSSARY\.md$/, /^apps\/web\/src\/components\/ui\//, /\/migrations\/meta\//];

/**
 * Whether the check reads this file. Third-party text is skipped: it may not be edited, so a common word in it
 * cannot fail our CI. That covers the skills installed from `skills-lock.json` (`installedSkills`).
 */
export function isChecked(file, installedSkills) {
  if (!INCLUDED.some((rule) => rule.test(file)) || EXCLUDED.some((rule) => rule.test(file))) return false;
  return !installedSkills.some((skill) => file.startsWith(`.agents/skills/${skill}/`));
}

const cellsOf = (line) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((cell) => cell.trim());

/** Reads the terms table and returns `{ term, forbidden }` for each row with a synonym between backticks. */
export function parseGlossary(markdown) {
  const entries = [];
  let column = -1;
  for (const line of markdown.split("\n")) {
    if (!line.trim().startsWith("|")) {
      column = -1; // the table ended
      continue;
    }
    const cells = cellsOf(line);
    if (column === -1) {
      column = cells.findIndex((cell) => cell.toLowerCase() === SYNONYMS_COLUMN);
      if (column === -1) column = -2; // table without the column: skip it until it ends
      continue;
    }
    if (column < 0 || cells.every((cell) => /^:?-{3,}:?$/.test(cell))) continue;
    const forbidden = [...(cells[column] ?? "").matchAll(/`([^`]+)`/g)].map((match) => match[1]);
    if (forbidden.length > 0) entries.push({ term: cells[0].replace(/[`*]/g, ""), forbidden });
  }
  return entries;
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Word boundary: the synonym does not count inside another word (`salada`), an identifier
// (`sala_id`, `salaId`) or a hyphenated compound (`multi-tenant`, `feat/12-inbox`).
const BEFORE = "(?<![\\p{L}\\p{N}_]|[\\p{L}\\p{N}]-)";
const AFTER = "(?![\\p{L}\\p{N}_]|-[\\p{L}\\p{N}])";

const IGNORE = /glossary-ignore(?::(.*))?/i;
const COMMENT_END = /(-->|\*\/\}?)\s*$/;

/** Reason of the line's `glossary-ignore`: `undefined` if there is no such comment, `""` if it has no reason. */
export function ignoreReason(line) {
  const match = IGNORE.exec(line);
  if (!match) return undefined;
  const reason = (match[1] ?? "").replace(COMMENT_END, "").trim();
  return /\p{L}{3,}/u.test(reason) ? reason : "";
}

/**
 * Finds the forbidden synonyms in a text, by whole word and case-insensitively.
 * A line with `glossary-ignore: <reason>` is skipped; without a reason, the hit comes back with `missingReason`.
 */
export function findForbidden(text, entries) {
  const hits = [];
  const patterns = entries.flatMap(({ term, forbidden }) =>
    forbidden.map((word) => ({
      term,
      word,
      pattern: new RegExp(`${BEFORE}${escapeRegExp(word)}${AFTER}`, "iu"),
    })),
  );
  for (const [index, line] of text.split("\n").entries()) {
    const reason = ignoreReason(line);
    if (reason) continue;
    for (const { term, word, pattern } of patterns) {
      if (!pattern.test(line)) continue;
      hits.push({ line: index + 1, word, term, ...(reason === "" ? { missingReason: true } : {}) });
    }
  }
  return hits;
}

function main(argv) {
  const strict = argv.includes("--strict");
  const root = fileURLToPath(new URL("..", import.meta.url));
  const entries = parseGlossary(readFileSync(new URL(`../${GLOSSARY}`, import.meta.url), "utf8"));
  const lockFile = new URL("../skills-lock.json", import.meta.url);
  const installedSkills = existsSync(lockFile) ? Object.keys(JSON.parse(readFileSync(lockFile, "utf8")).skills) : [];
  const files = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter((file) => isChecked(file, installedSkills));

  let count = 0;
  for (const file of files) {
    let text;
    try {
      text = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    } catch {
      continue; // listed by git, but deleted in the working tree
    }
    for (const hit of findForbidden(text, entries)) {
      count += 1;
      const ignored = hit.missingReason
        ? " (glossary-ignore without a reason does not count: write `glossary-ignore: <reason>`)"
        : "";
      const message = `"${hit.word}": the glossary asks for "${hit.term}"${ignored}`;
      if (process.env.GITHUB_ACTIONS && !strict) {
        console.log(`::warning file=${file},line=${hit.line},title=Glossary::${message}`);
      } else {
        console.log(`${file}:${hit.line}: ${message}`);
      }
    }
  }

  const words = entries.reduce((total, entry) => total + entry.forbidden.length, 0);
  console.log(`check:glossary: ${count} occurrence(s) of ${words} forbidden synonym(s) in ${files.length} files`);
  if (count > 0) {
    console.log(`check:glossary: ${strict ? "replace with the glossary term" : "warning mode"}. See ${GLOSSARY}.`);
  }
  return count > 0 && strict ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
