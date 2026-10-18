import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  findBoundaryProblems,
  findCatalogProblems,
  findSourceProblems,
  findTrustProblems,
  readCatalog,
} from "./check-deps.mjs";

const script = fileURLToPath(new URL("./check-deps.mjs", import.meta.url));

// fails if: a package gains a dependency that crosses a boundary and nobody notices
test("a dependency that crosses a package boundary is reported with the package and the field", () => {
  const problems = findBoundaryProblems({
    "packages/contracts": { dependencies: { zod: "catalog:", hono: "catalog:" } },
    "packages/domain": { dependencies: { hono: "catalog:", pg: "catalog:" } },
    "apps/api": { dependencies: { pg: "catalog:" }, devDependencies: { pg: "catalog:" } },
    "apps/web": { dependencies: { "@agora/api": "workspace:*" }, devDependencies: { "@agora/domain": "workspace:*" } },
  });
  assert.equal(problems.length, 6);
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

// fails if: a package gains a dependency nobody listed for it, in any field, because the lists only named what
// was forbidden (#30)
for (const [dir, field, name, allowed] of [
  ["apps/api", "dependencies", "hono", true],
  ["apps/api", "dependencies", "ioredis", false],
  ["apps/api", "dependencies", "postgres", false],
  ["apps/api", "devDependencies", "vitest", true],
  ["apps/api", "devDependencies", "pg", false],
  ["apps/run-worker", "devDependencies", "@temporalio/testing", true],
  ["apps/run-worker", "devDependencies", "drizzle-orm", false],
  ["apps/connectors", "dependencies", "@aws-sdk/client-s3", true],
  ["apps/connectors", "dependencies", "drizzle-orm", true],
  ["apps/connectors", "dependencies", "@redis/client", false],
  ["apps/connectors", "dependencies", "better-auth", false],
  ["apps/connectors", "devDependencies", "@temporalio/testing", true],
  ["apps/web", "devDependencies", "@agora/api", true],
  ["apps/web", "dependencies", "ioredis", false],
  ["packages/domain", "dependencies", "pg", true],
  ["packages/domain", "devDependencies", "drizzle-kit", true],
  ["packages/domain", "devDependencies", "hono", false],
  ["packages/contracts", "devDependencies", "vitest", true],
  ["packages/contracts", "devDependencies", "@agora/domain", false],
  ["packages/telemetry", "devDependencies", "@opentelemetry/api", false],
  ["packages/domain", "peerDependencies", "pg", false],
]) {
  test(`${dir}: "${name}" in ${field} is ${allowed ? "allowed" : "refused"}`, () => {
    const problems = findBoundaryProblems({ [dir]: { [field]: { [name]: "catalog:" } } });
    assert.deepEqual(
      problems.map((problem) => problem.split(". ")[0]),
      allowed ? [] : [`${dir}/package.json: "${name}" is not allowed in ${field}`],
    );
  });
}

// fails if: a new package enters the workspace with no list, and so with no boundary at all
test("a package without a list of allowed dependencies is reported", () => {
  assert.deepEqual(findBoundaryProblems({ "apps/classifier": { dependencies: { zod: "catalog:" } } }), [
    "apps/classifier/package.json: the package has no list of allowed dependencies. Add one to BOUNDARIES in " +
      "scripts/check-deps.mjs, with what each field may hold.",
  ]);
});

// fails if: the API or the web depends on Better Auth, which only the domain's adapter may import (ADR-0020)
test("Better Auth is refused in the API and the web, and allowed in the domain", () => {
  const problems = findBoundaryProblems({
    "packages/domain": { dependencies: { "better-auth": "catalog:" } },
    "apps/api": { dependencies: { "better-auth": "catalog:" } },
    "apps/web": { dependencies: { "@better-auth/core": "catalog:" } },
  });
  assert.deepEqual(
    problems.map((problem) => problem.split(":")[0]),
    ["apps/api/package.json", "apps/web/package.json"],
  );
});

// fails if: Temporal's worker reaches the domain, or pi and the Temporal client reach the API, or the worker skips
// the domain for the database or the models (#18, ADR-0034)
test("of Temporal the domain takes only the client; the API takes neither pi nor Temporal; the worker goes through the domain", () => {
  const problems = findBoundaryProblems({
    "packages/domain": {
      dependencies: {
        "@temporalio/client": "catalog:",
        "@temporalio/worker": "catalog:",
        "@earendil-works/pi-ai": "catalog:",
      },
    },
    "apps/api": { dependencies: { "@temporalio/client": "catalog:", "@earendil-works/pi-ai": "catalog:" } },
    "apps/run-worker": {
      dependencies: {
        "@temporalio/worker": "catalog:",
        "@agora/domain": "workspace:*",
        pg: "catalog:",
        "@earendil-works/pi-agent-core": "catalog:",
      },
    },
  });
  assert.deepEqual(
    problems.map((problem) => problem.split(" is not allowed")[0]),
    [
      'packages/domain/package.json: "@temporalio/worker"',
      'apps/api/package.json: "@temporalio/client"',
      'apps/api/package.json: "@earendil-works/pi-ai"',
      'apps/run-worker/package.json: "pg"',
      'apps/run-worker/package.json: "@earendil-works/pi-agent-core"',
    ],
  );
});

test("readCatalog reads workspaces.catalog of the root package.json, and nothing else", () => {
  const root = {
    devDependencies: { vitest: "catalog:" },
    workspaces: { packages: ["apps/*"], catalog: { zod: "^4.6.5", "@types/node": "^24.19.2" } },
  };
  assert.deepEqual(readCatalog(root), { zod: "^4.6.5", "@types/node": "^24.19.2" });
  assert.deepEqual(readCatalog({ workspaces: ["apps/*"] }), {});
});

// fails if: a version written directly in a package.json passes
test("a version outside the catalog is reported, and the message says where to declare it", () => {
  const problems = findCatalogProblems(
    { ".": { devDependencies: { vitest: "^5.0.3" } }, "apps/api": { dependencies: { hono: "catalog:" } } },
    { hono: "^4.13.13" },
  );
  assert.deepEqual(problems, [
    'package.json: "vitest" in devDependencies declares "^5.0.3". Declare the version once, under ' +
      '"workspaces.catalog" in the root package.json, and write "catalog:" here.',
  ]);
});

test("a catalog reference without an entry, and an entry nobody uses, are both reported", () => {
  const problems = findCatalogProblems({ "apps/api": { dependencies: { hono: "catalog:" } } }, { zod: "^4.6.5" });
  assert.equal(problems.length, 2);
  assert.match(problems[0], /"hono" points to the catalog, but the root package\.json has no entry/);
  assert.match(problems[1], /catalog entry "zod" is not used by any package\.json\. Remove it\./);
});

test("workspace packages do not need a catalog entry", () => {
  assert.deepEqual(findCatalogProblems({ "apps/api": { dependencies: { "@agora/domain": "workspace:*" } } }, {}), []);
});

// fails if: a catalog entry, an override or a resolution installs another package, or code from outside the
// registry, under a name the review already knows (#42)
for (const [spec, allowed] of [
  ["^4.6.5", true],
  ["1.1.0", true],
  ["~0.4.0", true],
  [">=1.2.0 <2", true],
  ["1.0.0-beta.1", true],
  ["4.6.0 - 4.6.5", true],
  ["1.2 - 1.4.x || >=2", true],
  ["npm:left-pad@^1.3.0", false],
  ["git+https://github.com/someone/zod.git", false],
  ["github:someone/zod", false],
  ["someone/zod", false],
  ["file:../zod", false],
  ["link:zod", false],
  ["https://example.com/zod-4.6.5.tgz", false],
  ["latest", false],
]) {
  test(`"${spec}" as a version is ${allowed ? "allowed" : "refused"} in the catalog, overrides and resolutions`, () => {
    const problems = findSourceProblems({
      ".": {
        workspaces: { catalog: { zod: spec } },
        overrides: { zod: spec },
        resolutions: { zod: spec },
      },
    });
    assert.deepEqual(
      problems.map((problem) => problem.split(". ")[0]),
      allowed
        ? []
        : ["workspaces.catalog", "overrides", "resolutions"].map(
            (field) => `package.json: "zod" in ${field} is "${spec}", which is not a version range`,
          ),
    );
  });
}

test("a refused source says to declare the other package under its own name", () => {
  const [problem] = findSourceProblems({ ".": { workspaces: { catalog: { zod: "npm:left-pad@^1.3.0" } } } });
  assert.match(
    problem,
    /Declare the package you want under its own name, with a version range, and say so in a "Dependência nova:" line/,
  );
});

// fails if: a dependency gets to run code on `bun install`
test("trustedDependencies missing or naming a package is reported; only an empty list passes", () => {
  assert.deepEqual(findTrustProblems({ trustedDependencies: [] }), []);
  const [missing] = findTrustProblems({});
  assert.match(missing, /^package\.json: "trustedDependencies" must be an empty list, and it is undefined\./);
  const [named] = findTrustProblems({ trustedDependencies: ["esbuild"] });
  assert.match(named, /it is \["esbuild"\]\. With it missing or with a name in it, Bun runs install scripts/);
});

test("the repository itself is inside the boundaries and uses only the catalog", () => {
  const result = spawnSync(process.execPath, [script], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /check:deps: \d+ package\.json inside the boundaries/);
});
