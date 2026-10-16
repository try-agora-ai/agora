// Searches the repository's text and code for the synonyms that `docs/GLOSSARY.md` says not to use.
// Only the synonyms written between backticks in the last column of the glossary table are searched
// ("machine-checked"); the ones without backticks are only guidance for reviewers.
//
// With `--strict`, exits with 1 when it finds any: that is how the `check:glossary` script in package.json
// calls it, so a forbidden synonym fails `bun run verify` and CI. Without the flag, it only warns.
//
// Escape hatch, meant to be rare: a `glossary-ignore: <reason>` comment on the same line. Without a reason
// it does not count.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isInstalledSkillFile, readInstalledSkills } from "./installed-skills.mjs";

const GLOSSARY = "docs/GLOSSARY.md";
const SYNONYMS_COLUMN = "sinônimos a não usar";

/**
 * Checked files: documentation, skills, architecture model, workflows, scripts, tests and our own source code,
 * including the migrations (where table and column names are born) and the web's json, css and html.
 */
const INCLUDED = [
  /^AGENTS\.md$/,
  /^README\.md$/,
  /^\.agents\/.+\.md$/,
  /^\.github\/.+\.md$/,
  /^\.github\/workflows\/.+\.ya?ml$/,
  /^docs\/.+\.md$/,
  /^architecture\/.+\.(c4|md)$/,
  /^(scripts|tests)\/.+\.(mjs|js|ts|sh|md)$/,
  /^(apps|packages|rust)\/.+\.(md|ts|tsx|rs|sql|json|css|html)$/,
];
/**
 * The glossary and this check's own tests spell the synonyms on purpose. The shadcn components and the
 * migration snapshots are generated.
 */
const EXCLUDED = [
  /^docs\/GLOSSARY\.md$/,
  /^scripts\/check-glossary\.test\.mjs$/,
  /^apps\/web\/src\/components\/ui\//,
  /\/migrations\/meta\//,
];

/**
 * Whether the check reads this file. Third-party text is skipped: it may not be edited, so a common word in it
 * cannot fail our CI. That covers the skills installed from `skills-lock.json` (`installedSkills`).
 */
export function isChecked(file, installedSkills) {
  if (!INCLUDED.some((rule) => rule.test(file)) || EXCLUDED.some((rule) => rule.test(file))) return false;
  return !isInstalledSkillFile(file, installedSkills);
}

/**
 * Whether the file is an ADR that may no longer be edited: one whose status is not "proposta" (`docs/adr/README.md`).
 * A synonym added to the glossary later cannot force a change to it, so only proposed ADRs are checked.
 */
export function isImmutableAdr(file, text) {
  if (!/^docs\/adr\/\d{4}-.+\.md$/.test(file)) return false;
  const status = /^\**Status:?\**:?\s*(.+)$/im.exec(text);
  return status !== null && !/^proposta\b/i.test(status[1].trim());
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

/** Without accents, so that a synonym written without its accents is caught too. */
const fold = (text) => text.normalize("NFD").replace(/\p{M}/gu, "");

/** The text matching either case, letter by letter: the case is what tells a camelCase boundary apart. */
const anyCase = (text) =>
  [...text]
    .map((char) => {
      const lower = char.toLowerCase();
      const upper = char.toUpperCase();
      return lower === upper ? escapeRegExp(char) : `[${lower}${upper}]`;
    })
    .join("");

/** One word of the synonym, alone or in its regular plural (`-s`, `-es`, `-ão` to `-ões`, `-l` to `-is`, `-m` to `-ns`). */
function wordPattern(word) {
  const ending = (cut, ...endings) => `${anyCase(word.slice(0, -cut))}(?:${endings.map(anyCase).join("|")})`;
  if (/ao$/i.test(word)) return ending(2, "ao", "oes", "aes", "aos");
  if (/l$/i.test(word)) return ending(1, "l", "is");
  if (/m$/i.test(word)) return ending(1, "m", "ns");
  if (/[rsz]$/i.test(word)) return `${anyCase(word)}(?:${anyCase("es")})?`;
  return `${anyCase(word)}(?:${anyCase("s")})?`;
}

// Boundaries, shown with `foo` as the synonym. It counts as a word and as part of an identifier: `room_foo`,
// `foo_id`, `fooId`, `getFoo`, `FOO_ID`, `foo-id`. It does not count inside another word (`food`, `afoot`, `FOOD`)
// nor after a hyphen (`multi-foo`, `feat/12-foo`), where it is the adjective of a compound and not a name.
const BEFORE = "(?:(?<![\\p{L}\\p{N}_]|[\\p{L}\\p{N}]-)|(?<=_)|(?<=[\\p{Ll}\\p{N}])(?=\\p{Lu}))";
const AFTER = "(?:(?![\\p{L}\\p{N}])|(?<=\\p{Ll})(?=\\p{Lu}))";

// Between the words of a synonym of several words, shown with `foo bar`: spaces in prose, or the joint of an
// identifier made from it (`foo_bar`, `FOO_BAR`, `foo-bar`, `fooBar`).
const BETWEEN = "(?:\\s+|[_-]|(?<=\\p{Ll})(?=\\p{Lu}))";

/** The pattern of a forbidden synonym, matched against text without accents. */
const synonymPattern = (synonym) =>
  new RegExp(`${BEFORE}${fold(synonym).trim().split(/\s+/).map(wordPattern).join(BETWEEN)}${AFTER}`, "u");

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
 * Finds the forbidden synonyms in a text, case- and accent-insensitively, in the plural and inside identifiers.
 * A line with `glossary-ignore: <reason>` is skipped; without a reason, the hit comes back with `missingReason`.
 */
export function findForbidden(text, entries) {
  const hits = [];
  const patterns = entries.flatMap(({ term, forbidden }) =>
    forbidden.map((word) => ({
      term,
      word,
      pattern: synonymPattern(word),
    })),
  );
  for (const [index, line] of text.split("\n").entries()) {
    const reason = ignoreReason(line);
    if (reason) continue;
    const folded = fold(line);
    for (const { term, word, pattern } of patterns) {
      if (!pattern.test(folded)) continue;
      hits.push({ line: index + 1, word, term, ...(reason === "" ? { missingReason: true } : {}) });
    }
  }
  return hits;
}

function main(argv) {
  const strict = argv.includes("--strict");
  const root = fileURLToPath(new URL("..", import.meta.url));
  const entries = parseGlossary(readFileSync(new URL(`../${GLOSSARY}`, import.meta.url), "utf8"));
  const installedSkills = readInstalledSkills(root);
  // Untracked files too: a new file is checked before `git add`, as CI will check it after the commit.
  const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
    cwd: root,
    encoding: "utf8",
  })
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
    if (isImmutableAdr(file, text)) continue;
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
