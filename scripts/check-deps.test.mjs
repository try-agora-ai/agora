import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { findBoundaryProblems, findCatalogProblems, parseCatalog } from "./check-deps.mjs";

const script = fileURLToPath(new URL("./check-deps.mjs", import.meta.url));

// fails if: a package gains a dependency that crosses a boundary and nobody notices
test("a dependency that crosses a package boundary is reported with the package and the field", () => {
  const problems = findBoundaryProblems({
    "packages/contracts": { dependencies: { zod: "catalog:", hono: "catalog:" } },
    "packages/domain": { dependencies: { hono: "catalog:", pg: "catalog:" } },
    "apps/api": { dependencies: { pg: "catalog:" }, devDependencies: { pg: "catalog:" } },
    "apps/web": { dependencies: { "@agora/api": "workspace:*" }, devDependencies: { "@agora/domain": "workspace:*" } },
  });
  assert.equal(problems.length, 5);
  assert.match(problems[0], /^packages\/contracts\/package\.json: "hono" is not allowed in dependencies\. Remove it/);
  assert.ok(
    problems.some((problem) => problem.startsWith('apps/web/package.json: "@agora/domain" is not allowed in dev')),
  );
});

test("manifests inside the boundaries produce no problem", () => {
  const manifests = {
    "packages/contracts": { dependencies: { zod: "catalog:" } },
    "apps/web": {
      dependencies: { "@agora/contracts": "workspace:*" },
      devDependencies: { "@agora/api": "workspace:*" },
    },
  };
  assert.deepEqual(findBoundaryProblems(manifests), []);
});

test("parseCatalog reads plain, quoted and scoped names and stops at the next top-level key", () => {
  const yaml = [
    "packages:",
    '  - "apps/*"',
    "catalog:",
    "  # comment",
    "  zod: ^4.6.5",
    '  "@types/node": ^24.19.2',
    "  '@hono/node-server': \"^2.1.4\"",
    "",
    "catalogMode: strict",
    "  not-in-catalog: 1.0.0",
  ].join("\n");
  assert.deepEqual(parseCatalog(yaml), { zod: "^4.6.5", "@types/node": "^24.19.2", "@hono/node-server": "^2.1.4" });
});

// fails if: a version written directly in a package.json passes
test("a version outside the catalog is reported, and the message says where to declare it", () => {
  const problems = findCatalogProblems(
    { ".": { devDependencies: { vitest: "^5.0.3" } }, "apps/api": { dependencies: { hono: "catalog:" } } },
    { hono: "^4.13.13" },
  );
  assert.deepEqual(problems, [
    'package.json: "vitest" in devDependencies declares "^5.0.3". Declare the version once, under "catalog:" in ' +
      'pnpm-workspace.yaml, and write "catalog:" here.',
  ]);
});

test("a catalog reference without an entry, and an entry nobody uses, are both reported", () => {
  const problems = findCatalogProblems({ "apps/api": { dependencies: { hono: "catalog:" } } }, { zod: "^4.6.5" });
  assert.equal(problems.length, 2);
  assert.match(problems[0], /"hono" points to the catalog, but pnpm-workspace\.yaml has no entry/);
  assert.match(problems[1], /catalog entry "zod" is not used by any package\.json\. Remove it\./);
});

test("workspace packages do not need a catalog entry", () => {
  assert.deepEqual(findCatalogProblems({ "apps/api": { dependencies: { "@agora/domain": "workspace:*" } } }, {}), []);
});

test("the repository itself is inside the boundaries and uses only the catalog", () => {
  const result = spawnSync(process.execPath, [script], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /check:deps: \d+ package\.json inside the boundaries/);
});
