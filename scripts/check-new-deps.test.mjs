import assert from "node:assert/strict";
import { test } from "node:test";
import { approvedDependencies, findNewDependencies, readApprovals } from "./check-new-deps.mjs";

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

// fails if: an override or a resolution swaps the code installed under a known name without a line (#42)
test("an entry added to overrides or resolutions is a new dependency, even for a package already declared", () => {
  const added = findNewDependencies([
    {
      path: "package.json",
      before: { devDependencies: { zod: "catalog:" }, overrides: { hono: "4.13.13" } },
      after: {
        devDependencies: { zod: "catalog:" },
        overrides: { hono: "4.13.14", zod: "4.6.5" },
        resolutions: { "left-pad": "1.3.0" },
      },
    },
  ]);
  assert.deepEqual(added, [
    { name: "zod", path: "package.json" },
    { name: "left-pad", path: "package.json" },
  ]);
});

test("approval lines name the package, with or without backticks, and need a reason", () => {
  const body = [
    "## O que mudou",
    "",
    "Dependência nova: knip — acha código morto.",
    "dependência nova: `@scope/pkg` - cliente oficial do serviço",
    "- Dependência nova: in-a-list — conferida no registro oficial",
    "  * Dependência nova: `nested-item` – usada pelo teste de carga",
    "Dependência nova: no-reason —",
    "Dependência nova: dash-only — -",
    "Dependência nova: placeholder — <motivo>",
    "Dependência nova: generic — pacote necessário",
    "Uma dependência nova: inline — não conta porque não começa a linha",
  ].join("\n");
  assert.deepEqual([...approvedDependencies(body)], ["knip", "@scope/pkg", "in-a-list", "nested-item"]);
  assert.deepEqual([...approvedDependencies(null)], []);
});

// fails if: an approval the founder cannot see on the pull request page is accepted
test("an approval line inside an HTML comment does not count", () => {
  const line = "Dependência nova: left-pad — invisível na página do pull request";
  assert.deepEqual([...approvedDependencies(`<!-- ${line} -->`)], []);
  assert.deepEqual([...approvedDependencies(`<!--\n${line}\n-->`)], []);
  assert.deepEqual([...approvedDependencies(`<!--\ntexto\n\n- ${line}\n\n-->\n`)], []);
  assert.deepEqual([...approvedDependencies(`<!-- nunca fechado\n${line}\n`)], []);
  assert.deepEqual([...approvedDependencies(`<!-- modelo -->\n${line}\n`)], ["left-pad"]);
});

test("a refused approval line says why, and a later valid line for the same package wins", () => {
  const { approved, refused } = readApprovals(
    [
      "Dependência nova: left-pad —",
      "Dependência nova: knip — ajuste",
      "Dependência nova: knip — acha código morto",
    ].join("\n"),
  );
  assert.deepEqual([...approved], ["knip"]);
  assert.deepEqual([...refused.keys()], ["left-pad"]);
  assert.match(refused.get("left-pad"), /^The "Dependência nova: left-pad" line has no reason after it\.$/);
});
