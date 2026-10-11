import assert from "node:assert/strict";
import { test } from "node:test";
import { approvedDependencies, findNewDependencies } from "./check-new-deps.mjs";

// fails if: a dependency added to any field of any package.json passes unnoticed
test("a dependency added to any field is reported with the manifest", () => {
  const added = findNewDependencies([
    {
      path: "apps/api/package.json",
      before: { dependencies: { hono: "catalog:" }, devDependencies: { vitest: "catalog:" } },
      after: {
        dependencies: { hono: "catalog:", "left-pad": "catalog:" },
        devDependencies: { vitest: "catalog:", knip: "^6.0.0" },
        optionalDependencies: { fsevents: "*" },
        peerDependencies: { react: ">=19" },
      },
    },
  ]);
  assert.deepEqual(
    added.map(({ name }) => name),
    ["left-pad", "knip", "fsevents", "react"],
  );
  assert.equal(added[0].path, "apps/api/package.json");
});

test("a new package.json counts every dependency it declares", () => {
  const added = findNewDependencies([
    { path: "apps/run-worker/package.json", before: undefined, after: { dependencies: { "@temporalio/worker": "1" } } },
  ]);
  assert.deepEqual(added, [{ name: "@temporalio/worker", path: "apps/run-worker/package.json" }]);
});

test("version changes, moves between fields, removals and workspace packages are not new dependencies", () => {
  const added = findNewDependencies([
    {
      path: "apps/web/package.json",
      before: { dependencies: { zod: "^4.0.0", react: "^19.0.0", gone: "1" }, devDependencies: {} },
      after: {
        dependencies: { zod: "^4.6.5", "@agora/contracts": "workspace:*" },
        devDependencies: { react: "^19.0.0" },
      },
    },
  ]);
  assert.deepEqual(added, []);
});

test("approval lines name the package, with or without backticks, and need a reason", () => {
  const body = [
    "## O que mudou",
    "",
    "Dependência nova: knip — acha código morto.",
    "dependência nova: `@scope/pkg` - cliente oficial do serviço",
    "Dependência nova: no-reason —",
    "Dependência nova: dash-only — -",
    "Uma dependência nova: inline — não conta porque não começa a linha",
  ].join("\n");
  assert.deepEqual([...approvedDependencies(body)], ["knip", "@scope/pkg"]);
  assert.deepEqual([...approvedDependencies(null)], []);
});
