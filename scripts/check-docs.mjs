// Checks that the documents agents read point at things that exist: every `AGENTS.md`, every document of
// `docs/` and our own skills (the installed ones are third-party text, issue #61). A pointer is a relative
// link, a `bun run <script>`, a skill cited as "skill `name`" and an `ADR-NNNN`. It also checks the three
// indexes kept by hand, both ways: the map of `docs/README.md`, the ADR index and the skills catalog.
//
// Usage: `node scripts/check-docs.mjs [root]`, as `bun run check:docs` in `bun run verify`.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { readInstalledSkills, SKILLS_DIR } from "./installed-skills.mjs";

const DOCS_MAP = "docs/README.md";
const ADR_DIR = "docs/adr";
const ADR_INDEX = `${ADR_DIR}/README.md`;
const SKILLS_CATALOG = `${SKILLS_DIR}/README.md`;
/** Folders that hold no document of ours, or that are not ours. */
const SKIPPED_DIRS = new Set(["node_modules", "dist", "build", "target", "coverage"]);

/** A target is either `<…>`, which may hold spaces (CommonMark), or a run without spaces. */
const LINK = /\[[^\]]*\]\((?:<([^>\n]*)>|([^)\s<]+))(?:\s+"[^"]*")?\)/g;
const INLINE_CODE = /(`+)[\s\S]*?\1/g;
const FENCE = /^\s*(`{3,}|~{3,})/;
/** Stops at what ends a command in prose or in a table: a backtick, a pipe, a closing parenthesis. */
const BUN_RUN = /\bbun run ([^\s`|)\]"']+)/g;
const SKILL_LIST = /\bskills? ((?:`[^`]+`(?:,? (?:e|ou|and|or) |, )?)+)/gi;
const SKILL_NAME = /^[a-z0-9][a-z0-9-]*$/;
const ADR_REF = /\bADR-(\d{4})\b/g;
const ADR_FILE = /^(\d{4})-.+\.md$/;

const toPosix = (path) => path.split(sep).join("/");
const readText = (root, path) => readFileSync(join(root, path), "utf8");

/** Paths, relative to `root`, of the files under `dir` that `keep` accepts; dot folders are skipped. */
function listFiles(root, dir, keep) {
  const found = [];
  const absolute = join(root, dir);
  if (!existsSync(absolute)) return found;
  for (const entry of readdirSync(absolute, { withFileTypes: true })) {
    const path = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (!entry.name.startsWith(".") && !SKIPPED_DIRS.has(entry.name)) found.push(...listFiles(root, path, keep));
    } else if (keep(path)) found.push(path);
  }
  return found.sort();
}

/**
 * Lines with their number and a flag for fenced code blocks: a link in a block is an example and is not
 * followed, but a command in it is still checked, since a block of commands is what agents copy. A fence
 * closes only on its own character, so a ``` line inside a ~~~ block does not end it.
 */
function linesOf(text) {
  let fence = null;
  return text.split("\n").map((line, index) => {
    const marker = FENCE.exec(line);
    const inFence = fence !== null || marker !== null;
    if (marker && fence === null) fence = marker[1][0];
    else if (marker && line.trim().startsWith(fence)) fence = null;
    return { line, number: index + 1, inFence };
  });
}

/** Repository paths that the links of a line point at; external links and anchors are not followed. */
function linkTargets(root, file, line) {
  const targets = [];
  for (const [, bracketed, bare] of line.replace(INLINE_CODE, "").matchAll(LINK)) {
    const raw = bracketed ?? bare;
    if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith("#") || raw === "") continue;
    const path = decodeURI(raw.replace(/[#?].*$/, ""));
    const from = path.startsWith("/") ? root : join(root, dirname(file));
    targets.push(toPosix(relative(root, join(from, path))));
  }
  return targets;
}

/** Every script name of the root package.json and of its workspaces. */
function scriptNames(root) {
  const read = (dir) => {
    const path = join(root, dir, "package.json");
    return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  };
  const rootPackage = read("");
  const patterns = rootPackage.workspaces?.packages ?? rootPackage.workspaces ?? [];
  const dirs = [""];
  for (const pattern of patterns) {
    if (!pattern.endsWith("/*")) dirs.push(pattern);
    else {
      const parent = pattern.slice(0, -2);
      if (!existsSync(join(root, parent))) continue;
      for (const entry of readdirSync(join(root, parent), { withFileTypes: true })) {
        if (entry.isDirectory()) dirs.push(`${parent}/${entry.name}`);
      }
    }
  }
  return new Set(dirs.flatMap((dir) => Object.keys(read(dir).scripts ?? {})));
}

function pointerProblems(root, file, scripts) {
  const problems = [];
  const skillExists = (name) => existsSync(join(root, SKILLS_DIR, name));
  for (const { line, number, inFence } of linesOf(readText(root, file))) {
    const where = `${file}:${number}`;
    if (!inFence) {
      for (const target of linkTargets(root, file, line)) {
        if (!existsSync(join(root, target))) problems.push(`${where}: link to "${target}", which does not exist.`);
      }
    }
    for (const [, token] of line.matchAll(BUN_RUN)) {
      const name = token.replace(/[.,;:]+$/, "");
      // `--filter <package>` and `--cwd <dir>` run a script of one package; placeholders name no script.
      if (name.startsWith("-") || /[<…]/.test(name)) continue;
      if (scripts.has(name) || existsSync(join(root, "node_modules/.bin", name))) continue;
      problems.push(`${where}: "bun run ${name}" names no script of a package.json nor a binary in node_modules/.bin.`);
    }
    for (const [, list] of line.matchAll(SKILL_LIST)) {
      for (const [, name] of list.matchAll(/`([^`]+)`/g)) {
        if (SKILL_NAME.test(name) && !skillExists(name)) {
          problems.push(`${where}: skill "${name}" has no folder in ${SKILLS_DIR}.`);
        }
      }
    }
    for (const [, number] of line.matchAll(ADR_REF)) {
      const exists = listFiles(root, ADR_DIR, (path) => posix.basename(path).startsWith(`${number}-`)).length > 0;
      if (!exists) problems.push(`${where}: ADR-${number} has no file in ${ADR_DIR}.`);
    }
  }
  return problems;
}

/** The repository paths that the links of `file`, outside code blocks, point at. */
function linksOf(root, file) {
  return new Set(
    linesOf(readText(root, file))
      .filter(({ inFence }) => !inFence)
      .flatMap(({ line }) => linkTargets(root, file, line)),
  );
}

/**
 * Every document of `docs/` is linked from the map, or from the `README.md` of its own folder when the map links
 * that README. Naming a folder is not enough: a document nobody links is a document nobody finds.
 */
function docsMapProblems(root) {
  if (!existsSync(join(root, DOCS_MAP))) return [];
  const linked = linksOf(root, DOCS_MAP);
  // The index lets the ADRs out of the map only when the map links it, like any folder README; a link to a
  // missing index already fails as a broken link.
  const adrIndexed = linked.has(ADR_INDEX);
  const inFolderIndex = (path) => {
    const readme = `${posix.dirname(path)}/README.md`;
    return (
      readme !== DOCS_MAP && linked.has(readme) && existsSync(join(root, readme)) && linksOf(root, readme).has(path)
    );
  };
  return listFiles(root, "docs", (path) => path.endsWith(".md"))
    .filter(
      (path) => path !== DOCS_MAP && !(adrIndexed && isIndexedAdr(path)) && !linked.has(path) && !inFolderIndex(path),
    )
    .map((path) => `${path}: not in the map of ${DOCS_MAP}. Add a row that links to it.`);
}

/** The ADRs that `adrIndexProblems` holds to the index; when the map links it, the map leaves them to it, for one message per ADR. */
const isIndexedAdr = (path) =>
  posix.dirname(path) === ADR_DIR && ADR_FILE.test(posix.basename(path)) && !path.startsWith(`${ADR_DIR}/0000-`);

/** Every numbered ADR but the template (`0000`) has a row in the index. */
function adrIndexProblems(root) {
  if (!existsSync(join(root, ADR_INDEX))) return [];
  const rows = new Set();
  for (const { line, inFence } of linesOf(readText(root, ADR_INDEX))) {
    if (!inFence && line.startsWith("|")) for (const target of linkTargets(root, ADR_INDEX, line)) rows.add(target);
  }
  return listFiles(root, ADR_DIR, isIndexedAdr)
    .filter((path) => !rows.has(path))
    .map((path) => `${path}: not in the index of ${ADR_INDEX}. Add its row.`);
}

/**
 * One file per ADR number: two pull requests that each take the next number pass on their own and, merged at
 * the same time, leave one `ADR-NNNN` naming two decisions (docs/DEVELOPMENT.md, "Número repetido de migration ou de ADR").
 */
function adrNumberProblems(root) {
  const byNumber = new Map();
  for (const path of listFiles(root, ADR_DIR, (path) => posix.dirname(path) === ADR_DIR)) {
    const number = ADR_FILE.exec(posix.basename(path))?.[1];
    if (number) byNumber.set(number, [...(byNumber.get(number) ?? []), path]);
  }
  return [...byNumber]
    .filter(([, paths]) => paths.length > 1)
    .map(
      ([number, paths]) =>
        `${ADR_DIR}: ADR-${number} is the number of ${paths.join(" and of ")}. Give the newer one the next free number.`,
    );
}

/** The catalog lists a skill in a table row whose first cell is `name`: one row per folder, and a folder per row. */
function skillsCatalogProblems(root) {
  if (!existsSync(join(root, SKILLS_CATALOG))) return [];
  const problems = [];
  const listed = new Set();
  for (const { line, number, inFence } of linesOf(readText(root, SKILLS_CATALOG))) {
    const row = inFence ? null : /^\|\s*`([^`]+)`\s*\|/.exec(line);
    if (!row) continue;
    listed.add(row[1]);
    if (!existsSync(join(root, SKILLS_DIR, row[1]))) {
      problems.push(`${SKILLS_CATALOG}:${number}: skill "${row[1]}" has no folder in ${SKILLS_DIR}.`);
    }
  }
  for (const entry of readdirSync(join(root, SKILLS_DIR), { withFileTypes: true })) {
    if (entry.isDirectory() && !listed.has(entry.name)) {
      problems.push(`${SKILLS_DIR}/${entry.name}: not in the catalog of ${SKILLS_CATALOG}. Add its row.`);
    }
  }
  return problems;
}

/** The documents whose pointers are checked: every AGENTS.md, docs/, and our skills with their catalog. */
function documents(root) {
  const installed = readInstalledSkills(root);
  const ours = (path) => path.endsWith(".md") && !installed.some((name) => path.startsWith(`${SKILLS_DIR}/${name}/`));
  return [
    ...listFiles(root, "", (path) => posix.basename(path) === "AGENTS.md"),
    ...listFiles(root, "docs", (path) => path.endsWith(".md")),
    ...(existsSync(join(root, SKILLS_DIR))
      ? readdirSync(join(root, SKILLS_DIR), { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .flatMap((entry) => listFiles(root, `${SKILLS_DIR}/${entry.name}`, ours))
      : []),
    ...(existsSync(join(root, SKILLS_CATALOG)) ? [SKILLS_CATALOG] : []),
  ];
}

/** One message per broken pointer or index entry in the repository at `root`. */
export function checkDocs(root) {
  const scripts = scriptNames(root);
  return [
    ...documents(root).flatMap((file) => pointerProblems(root, file, scripts)),
    ...docsMapProblems(root),
    ...adrIndexProblems(root),
    ...adrNumberProblems(root),
    ...(existsSync(join(root, SKILLS_DIR)) ? skillsCatalogProblems(root) : []),
  ];
}

if (import.meta.main) {
  const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url));
  const problems = checkDocs(root);
  for (const problem of problems) console.error(problem);
  console.log(`check:docs: ${problems.length} problem(s)`);
  if (problems.length > 0) process.exit(1);
}
