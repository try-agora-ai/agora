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
import { SyntaxKind } from "typescript/unstable/ast";
import { createScanner } from "typescript/unstable/ast/scanner";

const DOMAIN_SRC = "packages/domain/src";
/** Tokens after which a `/` divides; after any other token it starts a regex literal. */
const ENDS_OPERAND = new Set([
  SyntaxKind.Identifier,
  SyntaxKind.PrivateIdentifier,
  SyntaxKind.NumericLiteral,
  SyntaxKind.BigIntLiteral,
  SyntaxKind.StringLiteral,
  SyntaxKind.RegularExpressionLiteral,
  SyntaxKind.NoSubstitutionTemplateLiteral,
  SyntaxKind.TemplateTail,
  SyntaxKind.CloseParenToken,
  SyntaxKind.CloseBracketToken,
  SyntaxKind.CloseBraceToken,
  SyntaxKind.PlusPlusToken,
  SyntaxKind.MinusMinusToken,
  SyntaxKind.ThisKeyword,
  SyntaxKind.SuperKeyword,
  SyntaxKind.TrueKeyword,
  SyntaxKind.FalseKeyword,
  SyntaxKind.NullKeyword,
]);
const SPECIFIER = new Set([SyntaxKind.StringLiteral, SyntaxKind.NoSubstitutionTemplateLiteral]);

/**
 * The tokens of a source file, without comments and whitespace, read by the TypeScript scanner instead of by hand
 * (review of #209: a hand-written reader took the `//` that ends `/https?:\/\//` for a comment).
 */
function tokens(source) {
  const scanner = createScanner(true, undefined, source);
  const found = [];
  // `true` marks a `${` waiting for the `}` that resumes its template; `false` an ordinary brace.
  const braces = [];
  let previous;
  for (let kind = scanner.scan(); kind !== SyntaxKind.EndOfFile; kind = scanner.scan()) {
    if ((kind === SyntaxKind.SlashToken || kind === SyntaxKind.SlashEqualsToken) && !ENDS_OPERAND.has(previous)) {
      kind = scanner.reScanSlashToken();
    } else if (kind === SyntaxKind.CloseBraceToken && braces.at(-1) === true) {
      kind = scanner.reScanTemplateToken(false);
      if (kind === SyntaxKind.TemplateTail) braces.pop();
    } else if (kind === SyntaxKind.CloseBraceToken) {
      braces.pop();
    }
    // #1034: the scanner can return an empty private identifier for a bare `#` in JSX text. Every non-EOF
    // token must consume input, even when the scanner cannot recognize it in JavaScript mode.
    if (scanner.getTokenEnd() <= scanner.getTokenStart()) {
      scanner.resetTokenState(scanner.getTokenStart() + 1);
      kind = SyntaxKind.Unknown;
    }
    if (kind === SyntaxKind.TemplateHead) braces.push(true);
    else if (kind === SyntaxKind.OpenBraceToken) braces.push(false);
    found.push({ kind, value: scanner.getTokenValue() });
    previous = kind;
  }
  return found;
}

/**
 * Relative imports of a source file: `from "…"`, `import "…"` and `import("…")`, outside comments and strings. Not
 * covered: an `import()` whose path is built (a template with `${}`, a variable), `require()`, and a `/` after `)` or
 * `}` that starts a regex (`if (a) /re/`), which the scanner, without the parser, reads as a division.
 */
export function relativeImports(source) {
  const list = tokens(source);
  const found = [];
  list.forEach(({ kind }, i) => {
    let specifier;
    if (kind === SyntaxKind.FromKeyword && SPECIFIER.has(list[i + 1]?.kind)) specifier = list[i + 1];
    else if (kind === SyntaxKind.ImportKeyword && list[i + 1]?.kind === SyntaxKind.StringLiteral)
      specifier = list[i + 1];
    else if (
      kind === SyntaxKind.ImportKeyword &&
      list[i + 1]?.kind === SyntaxKind.OpenParenToken &&
      SPECIFIER.has(list[i + 2]?.kind)
    ) {
      specifier = list[i + 2];
    }
    if (specifier?.value.startsWith(".")) found.push(specifier.value);
  });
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
