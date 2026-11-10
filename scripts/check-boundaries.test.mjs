import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { findBoundaryViolations, findPackageEscapes, relativeImports } from "./check-boundaries.mjs";

const script = fileURLToPath(new URL("./check-boundaries.mjs", import.meta.url));

function scanInSubprocess(sources) {
  const result = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `import { readFileSync } from "node:fs";
       import { relativeImports } from ${JSON.stringify(new URL("./check-boundaries.mjs", import.meta.url).href)};
       console.log(JSON.stringify(JSON.parse(readFileSync(0, "utf8")).map(relativeImports)));`,
    ],
    { input: JSON.stringify(sources), encoding: "utf8", timeout: 1000 },
  );
  assert.equal(result.error, undefined, "the scanner must finish within one second");
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

// fails if: JSX text containing #{ leaves the scanner at the same position forever (#1034)
test("relativeImports finishes within one second on a source label in JSX", () => {
  assert.deepEqual(scanInSubprocess(["const label = <span>Source #{seq}</span>;"]), [[]]);
});

// fails if: literal #{ in JSX, templates or comments stalls scanning or hides the surrounding imports (#1034)
test("relativeImports finishes on hash braces in JSX, templates and comments and still reads imports", () => {
  const sources = [
    'import "./before.ts"; const label = <span>Source #{seq}</span>;',
    'import "./fragment.ts"; const label = <><span>#{seq}</span><em>#{other}</em></>;',
    'import "./attribute.ts"; const label = <span title="Source #{seq}">#{seq}</span>;',
    'const label = `Source #{seq} #{other}`; import "./after-template.ts";',
    '// Source #{seq}\nimport "./after-line-comment.ts";',
    '/* Source #{seq} */ import "./after-block-comment.ts";',
    '#{ import "./after-hash.ts"; }',
    'class Source { #seq = 1; } import "./after-private-field.ts";',
  ];
  assert.deepEqual(scanInSubprocess(sources), [
    ["./before.ts"],
    ["./fragment.ts"],
    ["./attribute.ts"],
    ["./after-template.ts"],
    ["./after-line-comment.ts"],
    ["./after-block-comment.ts"],
    ["./after-hash.ts"],
    ["./after-private-field.ts"],
  ]);
});

// fails if: any small input can keep the scanner from consuming the rest of its source (#1034)
test("relativeImports terminates on seeded random small inputs within one second", () => {
  const alphabet = "#{}$`'\"/\\*;()[]<>!= abc012\n\r\t\0é😀";
  let seed = 1034;
  const random = (limit) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 0x100000000) * limit);
  };
  const sources = Array.from({ length: 2000 }, () => {
    const length = random(65);
    let source = 'import "./sentinel.ts";\n';
    for (let i = 0; i < length; i++) source += alphabet[random(alphabet.length)];
    return source;
  });
  const imports = scanInSubprocess(sources);
  assert.equal(imports.length, 2000);
  assert.deepEqual(new Set(imports.map((specifiers) => specifiers[0])), new Set(["./sentinel.ts"]));
});

test("relativeImports finds static, type, re-export, side-effect and dynamic imports, and skips packages", () => {
  const source = [
    'import { a } from "./a.ts";',
    'import type { B } from "../b/index.ts";',
    'export { c } from "./c.ts";',
    'export * from "../d/index.ts";',
    'import "./side-effect.ts";',
    'const e = await import("../e/index.ts");',
    "import {",
    "  f,",
    '} from "../f/internal.ts";',
    'import { sql } from "drizzle-orm";',
  ].join("\n");
  assert.deepEqual(relativeImports(source), [
    "./a.ts",
    "../b/index.ts",
    "./c.ts",
    "../d/index.ts",
    "./side-effect.ts",
    "../e/index.ts",
    "../f/internal.ts",
  ]);
});

// fails if: a comment hides an import from the check, or a commented-out import is reported (#42)
test("relativeImports reads past comments between the braces and ignores an import that is only in a comment", () => {
  const source = [
    "import {",
    "  a, // don't",
    "  b, // one; two",
    '} from "../beta/secret.ts";',
    '// import { c } from "../beta/commented.ts";',
    '/* import { d } from "../beta/block.ts"; */',
    'const url = "https://example.com"; // import { e } from "../beta/after-string.ts";',
    'import { f } from "./kept.ts";',
  ].join("\n");
  assert.deepEqual(relativeImports(source), ["../beta/secret.ts", "./kept.ts"]);
});

// fails if: a dynamic import written with backticks escapes the check (#42)
test("relativeImports finds a dynamic import written with backticks and no interpolation", () => {
  assert.deepEqual(relativeImports("const m = await import(`../beta/secret.ts`);"), ["../beta/secret.ts"]);
});

// fails if: the `//` that ends a regex literal is read as a comment and hides the import after it (review of #209)
test("a forbidden import after a regex literal that ends in // is still reported", () => {
  const source =
    'export const load = (url: string) => /https?:\\/\\//.test(url) && import("../agents/create-agent.ts");';
  const problems = findBoundaryViolations([{ path: "modules/rooms/load.ts", source }]);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /module "rooms" reaches into module "agents"/);
});

// fails if: the code after an interpolated template is read as part of a string, or a `//` in it as a comment
test("relativeImports reads past a template with an interpolation, a regex with a backtick and a division", () => {
  const source = [
    "const a = `x #{y ? `in #{z}` : { k: 1 }.k} // not a comment`;",
    'import { b } from "./b.ts";',
    "const c = /`/.test(a) ? 4 / 2 : 1;",
    'import { d } from "./d.ts";',
    "const e = `#{d}`;",
    'import { f } from "./f.ts";',
    "const g = `g`;",
  ]
    .join("\n")
    // Written as #{ so that the lint does not take the test's own strings for templates.
    .replaceAll("#{", "${");
  assert.deepEqual(relativeImports(source), ["./b.ts", "./d.ts", "./f.ts"]);
});

// fails if: a module can reach into another module's internals
test("a module importing another module's internal file is reported; through index.ts it passes", () => {
  const problems = findBoundaryViolations([
    { path: "modules/rooms/post-message.ts", source: 'import { canPost } from "../policy/can-post.ts";' },
    { path: "modules/rooms/nested/deep.ts", source: 'import { x } from "../../policy/internal/x.ts";' },
    { path: "modules/rooms/list-rooms.ts", source: 'import { canRead } from "../policy/index.ts";' },
    { path: "modules/rooms/index.ts", source: 'export { postMessage } from "./post-message.ts";' },
    { path: "modules/rooms/nested/own.ts", source: 'import { y } from "../post-message.ts";' },
  ]);
  assert.equal(problems.length, 2);
  assert.match(
    problems[0],
    /^packages\/domain\/src\/modules\/rooms\/post-message\.ts: import "\.\.\/policy\/can-post\.ts": module "rooms" reaches into module "policy"\. Import from "modules\/policy\/index\.ts"/,
  );
  assert.match(problems[1], /modules\/rooms\/nested\/deep\.ts/);
});

// fails if: platform or ports start depending on business modules
test("platform and ports importing a module are reported, even through index.ts", () => {
  const problems = findBoundaryViolations([
    { path: "platform/db/create-db.ts", source: 'import { room } from "../../modules/rooms/index.ts";' },
    { path: "ports/llm.ts", source: 'import type { Run } from "../modules/runs/run.ts";' },
    { path: "platform/clock.ts", source: 'import type { Logger } from "./logger.ts";' },
  ]);
  assert.equal(problems.length, 2);
  assert.match(problems[0], /platform\/ must not import a module\. Move what is shared into platform\//);
  assert.match(problems[1], /ports\/ must not import a module/);
});

// fails if: a module reaches another module's internals through a file outside modules/ that re-exports them, or
// depends on an adapter instead of its port (#42)
test("a module imports outside modules/ only platform/, ports/ and deps.ts, and a test of a module also testing/", () => {
  const problems = findBoundaryViolations([
    { path: "modules/alpha/a.ts", source: 'import { x } from "../../hop.ts";' },
    { path: "modules/alpha/b.ts", source: 'import { pi } from "../../adapters/pi/pi-runtime.ts";' },
    { path: "modules/alpha/c.ts", source: 'import { scenario } from "../../testing/people.ts";' },
    { path: "modules/alpha/ok.ts", source: 'import type { Deps } from "../../deps.ts";' },
    { path: "modules/alpha/ok2.ts", source: 'import { ids } from "../../platform/ids.ts";' },
    { path: "modules/alpha/ok3.ts", source: 'import type { Mailer } from "../../ports/mailer.ts";' },
    { path: "modules/alpha/a.int.test.ts", source: 'import { scenario } from "../../testing/people.ts";' },
  ]);
  assert.deepEqual(
    problems.map((problem) => problem.split(". ")[0]),
    [
      'packages/domain/src/modules/alpha/a.ts: import "../../hop.ts": module "alpha" imports hop.ts, outside modules/, platform/ and ports/',
      'packages/domain/src/modules/alpha/b.ts: import "../../adapters/pi/pi-runtime.ts": module "alpha" imports adapters/pi/pi-runtime.ts, outside modules/, platform/ and ports/',
      'packages/domain/src/modules/alpha/c.ts: import "../../testing/people.ts": module "alpha" imports testing/people.ts, outside modules/, platform/ and ports/',
    ],
  );
  assert.match(problems[1], /An adapter is reached through its port in ports\/, and deps\.ts hands it in/);
});

test("files outside modules, platform and ports may import module files (schema.ts gathers the tables)", () => {
  const files = [
    { path: "schema.ts", source: 'export * from "./modules/rooms/rooms.schema.ts";' },
    { path: "index.ts", source: 'export { postMessage } from "./modules/rooms/index.ts";' },
    { path: "modules/rooms/post-message.ts", source: 'import type { Deps } from "../../deps.ts";' },
  ];
  assert.deepEqual(findBoundaryViolations(files), []);
});

// fails if: a relative path reaches another package's files, around its exports and every import rule (#30)
test("a relative import into another package is reported with the package name to import instead", () => {
  const problems = findPackageEscapes([
    {
      path: "apps/web/src/zz/probe.ts",
      source: 'import { greet } from "../../../../packages/domain/src/modules/example/greet.ts";',
    },
    {
      path: "apps/api/src/app.ts",
      source: 'import type { Db } from "../../../packages/domain/src/platform/db/create-db.ts";',
    },
    { path: "packages/domain/src/x.ts", source: 'import { Problem } from "../../contracts/src/problem.ts";' },
    { path: "apps/run-worker/src/worker.ts", source: 'const app = await import("../../api/src/app.ts");' },
  ]);
  assert.deepEqual(
    problems.map((problem) => problem.split(". ")[0]),
    [
      'apps/web/src/zz/probe.ts: import "../../../../packages/domain/src/modules/example/greet.ts": apps/web reaches into packages/domain by its path',
      'apps/api/src/app.ts: import "../../../packages/domain/src/platform/db/create-db.ts": apps/api reaches into packages/domain by its path',
      'packages/domain/src/x.ts: import "../../contracts/src/problem.ts": packages/domain reaches into packages/contracts by its path',
      'apps/run-worker/src/worker.ts: import "../../api/src/app.ts": apps/run-worker reaches into apps/api by its path',
    ],
  );
  assert.match(problems[0], /Import it by its package name, through what its package\.json exports/);
});

test("relative imports inside the package, and into the shared test setup at the root, pass", () => {
  const files = [
    {
      path: "apps/api/vitest.config.ts",
      source: 'import { integrationTest } from "../../tests/vitest.integration.ts";',
    },
    { path: "apps/api/src/routes/health.routes.ts", source: 'import { factory } from "../http/factory.ts";' },
    { path: "packages/domain/src/modules/rooms/x.ts", source: 'import type { Deps } from "../../deps.ts";' },
  ];
  assert.deepEqual(findPackageEscapes(files), []);
});

// fails if: the command stops running one of the two rules, so a forbidden import passes with exit 0 (#30)
test("the command exits 1 on a real relative import into another package and on a module reaching into another", () => {
  const dir = mkdtempSync(join(tmpdir(), "check-boundaries-"));
  try {
    const write = (path, text) => {
      mkdirSync(join(dir, path, ".."), { recursive: true });
      writeFileSync(join(dir, path), text);
    };
    write("packages/domain/src/modules/example/greet.ts", "export const greet = () => 'hi';\n");
    write("packages/domain/src/modules/example/index.ts", 'export { greet } from "./greet.ts";\n');
    write("apps/web/src/main.ts", "export const ok = 1;\n");
    mkdirSync(join(dir, "scripts"));
    copyFileSync(script, join(dir, "scripts/check-boundaries.mjs"));
    // The script reads imports with the scanner of the `typescript` package, resolved from the copy's directory.
    symlinkSync(fileURLToPath(new URL("../node_modules", import.meta.url)), join(dir, "node_modules"));
    const run = () => spawnSync(process.execPath, ["scripts/check-boundaries.mjs"], { cwd: dir, encoding: "utf8" });
    const clean = run();
    assert.equal(clean.status, 0, clean.stderr);

    write("apps/web/src/probe.ts", 'import { greet } from "../../../packages/domain/src/modules/example/greet.ts";\n');
    write("packages/domain/src/modules/rooms/post.ts", 'import { greet } from "../example/greet.ts";\n');
    const forbidden = run();
    assert.equal(forbidden.status, 1);
    assert.deepEqual(
      forbidden.stderr
        .split("\n")
        .filter((line) => line.includes(": import "))
        .map((line) => line.split(". ")[0]),
      [
        'apps/web/src/probe.ts: import "../../../packages/domain/src/modules/example/greet.ts": apps/web reaches into packages/domain by its path',
        'packages/domain/src/modules/rooms/post.ts: import "../example/greet.ts": module "rooms" reaches into module "example"',
      ],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the repository itself is inside the module boundaries", () => {
  const result = spawnSync(process.execPath, [script], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /check:boundaries: \d+ files/);
});
