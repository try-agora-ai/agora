// Checks the boundaries inside packages/domain that Biome cannot express, because its import rules
// match the text of the import and not the file it resolves to (ADR-0015):
//
// - a module in `src/modules/<a>` imports another module only through that module's `index.ts`;
// - `src/platform` and `src/ports` do not import modules.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const DOMAIN_SRC = "packages/domain/src";
const IMPORT =
  /(?:\bimport\b|\bexport\b)\s+(?:type\s+)?(?:[^'"`;]*?\bfrom\s*)?["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)/g;

/** Relative imports of a source file, as written. */
export function relativeImports(source) {
  const found = [];
  for (const match of source.matchAll(IMPORT)) {
    const specifier = match[1] ?? match[2] ?? "";
    if (specifier.startsWith(".")) found.push(specifier);
  }
  return found;
}

/** `modules/<name>/...` → `<name>`; anything else → `undefined`. */
const moduleOf = (path) => /^modules\/([^/]+)\//.exec(path)?.[1];
const layerOf = (path) => /^(platform|ports)\//.exec(path)?.[1];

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
      if (to === undefined) continue;
      const where = `${DOMAIN_SRC}/${path}: import "${specifier}"`;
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

function sourceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx|mts|cts)$/.test(entry.name) ? [path] : [];
  });
}

function main() {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const src = join(root, DOMAIN_SRC);
  const files = sourceFiles(src).map((file) => ({
    path: relative(src, file).split(sep).join("/"),
    source: readFileSync(file, "utf8"),
  }));
  const problems = findBoundaryViolations(files);
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    console.error('\nSee .agents/skills/arquitetura/SKILL.md, section "Quem pode importar quem".');
    return 1;
  }
  console.log(`check:boundaries: ${files.length} files of ${dirname(DOMAIN_SRC)} inside the module boundaries`);
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(main());
}
