// Checks the boundaries that Biome cannot express, because its import rules match the text of the import and
// not the file it resolves to (ADR-0015):
//
// - a file of `apps/<x>` or `packages/<x>` reaches another package only by its name, never by a relative path
//   (`../../contracts/src` has no "packages" in its text, and it skips the exports and every import rule) (#30);
// - in packages/domain, a module in `src/modules/<a>` imports another module only through that module's
//   `index.ts`;
// - in packages/domain, `src/platform` and `src/ports` do not import modules;
// - in packages/domain, a module imports nothing else outside `src/modules` but `platform/`, `ports/` and `deps.ts`,
//   and its tests also `testing/`.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const DOMAIN_SRC = "packages/domain/src";
const IMPORT =
  /(?:\bimport\b|\bexport\b)\s+(?:type\s+)?(?:[^'"`;]*?\bfrom\s*)?["']([^"']+)["']|\bimport\s*\(\s*(?:["']([^"']+)["']|`([^`$]+)`)\s*\)/g;
// A string is matched first so that a `//` or `/*` inside it is not taken for a comment.
const STRING_OR_COMMENT = /("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`)|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;

/**
 * Relative imports of a source file, as written, outside comments. Not covered, as a text read can tell: an
 * `import()` whose path is built (a template with `${}`, a variable), `require()`, and import text inside a string,
 * which is reported as if it were an import.
 */
export function relativeImports(source) {
  const found = [];
  const code = source.replace(STRING_OR_COMMENT, (_comment, string) => string ?? "");
  for (const match of code.matchAll(IMPORT)) {
    const specifier = match[1] ?? match[2] ?? match[3] ?? "";
    if (specifier.startsWith(".")) found.push(specifier);
  }
  return found;
}

/** `modules/<name>/...` → `<name>`; anything else → `undefined`. */
const moduleOf = (path) => /^modules\/([^/]+)\//.exec(path)?.[1];
const layerOf = (path) => /^(platform|ports)\//.exec(path)?.[1];

/**
 * What a module file may import outside `modules/`. A closed list, so that a file elsewhere in `src` cannot become a
 * way into another module's internals (`../../hop.ts` re-exporting them; `testing/` imports them) and a module does
 * not depend on an adapter (skill `arquitetura`, "Quem pode importar quem") (#42).
 */
const reachableFromModule = (path, target) =>
  layerOf(target) !== undefined ||
  target === "deps.ts" ||
  (/\.test\.[cm]?[jt]sx?$/.test(path) && target.startsWith("testing/"));

/**
 * @param {{ path: string, source: string }[]} files paths relative to `packages/domain/src`, with `/`
 * @returns {string[]} one message per forbidden import
 */
export function findBoundaryViolations(files) {
  const problems = [];
  for (const { path, source } of files) {
    const from = moduleOf(path);
    const layer = layerOf(path);
    for (const specifier of relativeImports(source)) {
      const target = posix.normalize(posix.join(posix.dirname(path), specifier));
      const to = moduleOf(target);
      const where = `${DOMAIN_SRC}/${path}: import "${specifier}"`;
      if (to === undefined) {
        if (from !== undefined && !reachableFromModule(path, target)) {
          problems.push(
            `${where}: module "${from}" imports ${target}, outside modules/, platform/ and ports/. A module reaches ` +
              "another module only through its index.ts, and what it shares goes to platform/. An adapter is " +
              "reached through its port in ports/, and deps.ts hands it in.",
          );
        }
        continue;
      }
      if (layer) {
        problems.push(
          `${where}: ${layer}/ must not import a module. Move what is shared into ${layer}/, or have the module ` +
            "pass it in as an argument.",
        );
      } else if (from !== undefined && from !== to && target !== `modules/${to}/index.ts`) {
        problems.push(
          `${where}: module "${from}" reaches into module "${to}". Import from "modules/${to}/index.ts" and ` +
            "export there what other modules may use.",
        );
      }
    }
  }
  return problems;
}

/** `apps/<name>/...` or `packages/<name>/...` → that directory; anything else (`tests/`) → `undefined`. */
const packageOf = (path) => /^((?:apps|packages)\/[^/]+)\//.exec(path)?.[1];

/**
 * @param {{ path: string, source: string }[]} files paths relative to the repository root, with `/`
 * @returns {string[]} one message per relative import that lands in another package
 */
export function findPackageEscapes(files) {
  const problems = [];
  for (const { path, source } of files) {
    const from = packageOf(path);
    for (const specifier of relativeImports(source)) {
      const to = packageOf(posix.normalize(posix.join(posix.dirname(path), specifier)));
      if (to === undefined || to === from) continue;
      problems.push(
        `${path}: import "${specifier}": ${from ?? "this file"} reaches into ${to} by its path. Import it by its ` +
          "package name, through what its package.json exports; if this package may not import it, move the code " +
          "to the package that owns it.",
      );
    }
  }
  return problems;
}

const SKIPPED = new Set(["node_modules", "dist", "coverage", "target"]);

function sourceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (SKIPPED.has(entry.name) || entry.name.startsWith(".")) return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(entry.name) ? [path] : [];
  });
}

const readFrom = (base) => (file) => ({
  path: relative(base, file).split(sep).join("/"),
  source: readFileSync(file, "utf8"),
});

function main() {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const files = ["apps", "packages"].flatMap((group) => sourceFiles(join(root, group))).map(readFrom(root));
  const domainFiles = sourceFiles(join(root, DOMAIN_SRC)).map(readFrom(join(root, DOMAIN_SRC)));
  const problems = [...findPackageEscapes(files), ...findBoundaryViolations(domainFiles)];
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    console.error('\nSee .agents/skills/arquitetura/SKILL.md, section "Quem pode importar quem".');
    return 1;
  }
  console.log(
    `check:boundaries: ${files.length} files of apps and packages inside their package, ${domainFiles.length} of ` +
      `${dirname(DOMAIN_SRC)} inside the module boundaries`,
  );
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(main());
}
