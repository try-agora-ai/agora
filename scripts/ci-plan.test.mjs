import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ciPlan, fullPlan, packageChange, phaseLimit, touchesCompose } from "./ci-plan.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const plan = (files, baseVersion = () => undefined) => ciPlan(files, root, baseVersion);
const names = (files, baseVersion) => plan(files, baseVersion).map(({ name }) => name);
const e2eOf = (files) =>
  plan(files)
    .find(({ name }) => name === "e2e")
    ?.command.slice(3) ?? [];
const ALWAYS = ["install", "audit", "static", "typecheck", "test:scripts", "test:mutation:changed"];
const has = (files, ...expected) => {
  const selected = names(files);
  for (const name of expected) assert.ok(selected.includes(name), `${files} must select ${name}: ${selected}`);
};
const lacks = (files, ...unexpected) => {
  const selected = names(files);
  for (const name of unexpected) assert.ok(!selected.includes(name), `${files} must skip ${name}: ${selected}`);
};
const HEAVY = ["build", "images", "e2e", "rust", "architecture"];
const MAP = JSON.parse(readFileSync(new URL("../e2e/spec-map.json", import.meta.url), "utf8"));
const SMOKE = MAP.smoke;

// fails if: a pull request can skip a step that catches what it did not touch: lint of an untouched file (#743), a
// script test broken by the web (#722)
test("every diff runs lint, types, script tests and diff mutation", () => {
  for (const files of [["docs/REVIEW.md"], ["scripts/verify.mjs"], ["apps/web/src/App.tsx"], ["rust/Cargo.toml"]]) {
    has(files, ...ALWAYS);
  }
  const lint = plan(["docs/REVIEW.md"])
    .find(({ name }) => name === "static")
    .command.join(" ");
  assert.match(lint, /bun run lint/);
});

// fails if: a documentation diff pays for package tests, a build, images or e2e
test("a documents-only diff takes the light path", () => {
  assert.deepEqual(names(["docs/REVIEW.md", "README.md", "apps/web/AGENTS.md", "plans/x.md"]), ALWAYS);
});

// fails if: the link of #740 is lost: the agent's editor changed, tools-and-agents stopped working, and nothing ran it
// until the nightly run found it (#823)
test("the agent's editor and catalog reach the journeys that walk through them", () => {
  for (const file of [
    "apps/web/src/components/agora/agent-builder.tsx",
    "apps/web/src/components/agora/capabilities-block.tsx",
    "apps/web/src/components/agora/catalog-dialog.tsx",
    "apps/web/src/components/agora/add-tool-dialog.tsx",
  ]) {
    const specs = e2eOf([file]);
    assert.ok(specs.includes("tools-and-agents.spec.ts"), `${file}: ${specs}`);
    assert.ok(specs.includes("library-na-room.spec.ts"), `${file}: ${specs}`);
  }
});

// fails if: a change in the app does not reach the smoke journeys (#742 broke room-viva, fixed by #746)
test("a change in the app runs the smoke journeys and its build, and not the images", () => {
  for (const file of ["apps/web/src/App.tsx", "apps/api/src/deps.ts", "packages/domain/src/x.ts", "rust/x.rs"]) {
    for (const spec of SMOKE) assert.ok(e2eOf([file]).includes(spec), `${file} must run ${spec}`);
    has([file], "build");
    lacks([file], "images");
  }
  has(["rust/crates/core/src/index.rs"], "rust");
  assert.ok(e2eOf(["rust/crates/core/src/index.rs"]).includes("library-na-room.spec.ts"));
});

// fails if: a file with no area runs the whole set, which is the cost this map exists to avoid
test("a file with no area runs only the smoke journeys", () => {
  assert.deepEqual(e2eOf(["apps/web/src/lib/format-date.ts"]), [...SMOKE].sort());
  assert.ok(e2eOf(["apps/web/src/lib/format-date.ts"]).length <= 2, "the smoke set stays small");
});

// fails if: the map and the journeys drift apart: a spec nobody selects runs only at night, and a name that no longer
// exists is dropped without a word
test("every journey is on the map, and every name on the map is a journey", () => {
  const specs = readdirSync(new URL("../e2e/", import.meta.url)).filter((file) => file.endsWith(".spec.ts"));
  const tracked = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" }).split("\n");
  const mapped = new Set([...SMOKE, ...MAP.areas.flatMap((area) => area.specs)]);
  assert.deepEqual([...mapped].filter((spec) => !specs.includes(spec)).sort(), []);
  assert.deepEqual(specs.filter((spec) => !mapped.has(spec)).sort(), []);
  for (const { area, why, paths } of MAP.areas) {
    assert.ok(why && area && paths.length > 0, `${area} says why and where`);
    for (const path of paths) {
      const rule = new RegExp(path);
      assert.ok(
        tracked.some((file) => rule.test(file)),
        `${area}: ${path} matches no file, so it connects nothing`,
      );
    }
  }
});

// fails if: a package's dependents keep their old tests: the web imports the API and the contracts (#665, #718, #642)
test("a change selects the tests of everything that depends on it, transitively", () => {
  has(["apps/api/src/routes/rooms.dto.ts"], "test apps/api", "test apps/web");
  has(
    ["packages/domain/src/modules/runs/post-run-reply.ts"],
    "test packages/domain",
    "test apps/api",
    "test apps/connectors",
    "test apps/run-worker",
    "test apps/web",
  );
  has(
    ["packages/contracts/src/tools.ts"],
    "test packages/contracts",
    "test packages/domain",
    "test apps/api",
    "test apps/web",
  );
  has(["packages/telemetry/src/index.ts"], "test packages/telemetry", "test apps/api", "test apps/run-worker");
  lacks(["apps/web/src/App.tsx"], "test apps/api", "test packages/domain");
});

// fails if: every Markdown file counts as a document: the worker's usage guide is what the app answers from (#779, #795)
test("Markdown the app ships is not a document", () => {
  has(["apps/run-worker/help/agents.md"], "test apps/run-worker", "e2e");
  has(["apps/run-worker/help/README.md"], "test apps/run-worker", "e2e");
  has(["packages/domain/src/prompts/system.md"], "test packages/domain");
});

// fails if: a path no rule knows is treated as harmless, or an empty diff as nothing to do
test("a path no rule knows runs every package's tests; an empty diff runs everything", () => {
  const workspaceTests = fullPlan(root)
    .map(({ name }) => name)
    .filter((name) => name.startsWith("test "));
  for (const file of ["tests/global-setup.ts", ".env.example", "new/x"]) {
    has([file], ...workspaceTests, "rust", "build");
    lacks([file], "images");
    assert.deepEqual(e2eOf([file]), [...SMOKE].sort());
  }
  assert.deepEqual(
    names([]),
    fullPlan(root).map(({ name }) => name),
  );
  has([], ...HEAVY, ...ALWAYS, "check:bundle", "test apps/web", "test packages/telemetry");
  assert.deepEqual(e2eOf([]), [], "the whole set takes no spec names");
});

// fails if: a change limited to tests pays for the journeys, or to a spec for the others
test("tests select only what they exercise", () => {
  const webTest = names(["apps/web/src/App.test.tsx"]);
  assert.ok(webTest.includes("test apps/web"));
  lacks(["apps/web/src/App.test.tsx"], ...HEAVY);
  lacks(["apps/api/src/x.int.test.ts"], "test apps/web");
  assert.deepEqual(e2eOf(["e2e/room-switch.spec.ts"]), ["room-switch.spec.ts"]);
  lacks(["e2e/room-switch.spec.ts"], "build", "images");
  lacks(["e2e/gone-long-ago.spec.ts"], "e2e");
});

// fails if: selecting the permissions journey leaves out the Library journey that connects its sources
// (#839 failed with "No connections yet" when the path-selected plan omitted that prerequisite)
test("the permissions journey includes the Library journey that connects its sources", () => {
  assert.deepEqual(e2eOf(["e2e/permissoes-e-gate.spec.ts"]), ["library-na-room.spec.ts", "permissoes-e-gate.spec.ts"]);
  for (const files of [
    ["packages/domain/src/modules/policy/can-read-room.ts"],
    ["e2e/permissoes-e-gate.spec.ts", "e2e/library-na-room.spec.ts"],
  ]) {
    const specs = e2eOf(files);
    assert.ok(specs.includes("permissoes-e-gate.spec.ts"));
    assert.equal(specs.filter((spec) => spec === "library-na-room.spec.ts").length, 1);
    assert.ok(specs.indexOf("library-na-room.spec.ts") < specs.indexOf("permissoes-e-gate.spec.ts"));
  }
});

// fails if: a shared helper runs journeys that do not use it, or misses one that does, also through another helper
test("a helper selects the journeys that import it", () => {
  const specs = e2eOf(["e2e/support/linear-tool.ts"]);
  assert.ok(specs.includes("tools-and-agents.spec.ts"), `${specs}`);
  assert.ok(specs.includes("tools-in-an-archived-room.spec.ts"), `${specs}`);
  assert.ok(!specs.includes("sign-in-page.spec.ts"), `${specs}`);
  const everyone = e2eOf(["e2e/support/config.ts"]);
  assert.ok(everyone.length > specs.length, "imported by other helpers");
  assert.deepEqual(e2eOf(["e2e/global-setup.ts"]), [...SMOKE].sort());
});

// fails if: images run for what cannot change how they build, or not for what can
test("images follow what builds them", () => {
  for (const file of [
    "apps/web/Dockerfile",
    "rust/crates/core/Dockerfile",
    "scripts/smoke-images.sh",
    ".dockerignore",
  ]) {
    has([file], "images");
    lacks([file], "e2e", "build");
  }
  has(["apps/web/nginx.conf.template"], "images");
  has(["scripts/copy-package-closure.mjs"], "images");
  for (const file of ["bun.lock", "compose.yaml", "docker/postgres/init.sql"]) {
    has([file], "images", "e2e", "test apps/web", "test packages/domain");
  }
  assert.ok(
    fullPlan(root).some(({ name }) => name === "images"),
    "the nightly run always builds them",
  );
  has(["architecture/model.c4"], "architecture");
  lacks(["architecture/model.c4"], "e2e", "images");
  lacks(["scripts/verify.mjs", ".github/workflows/ci.yml", "e2e/quarantine.txt", "e2e/spec-map.json"], ...HEAVY);
});

const PKG = {
  name: "x",
  scripts: { a: "1" },
  dependencies: { hono: "1" },
  devDependencies: { vitest: "1" },
};
const edited = (changes) => JSON.stringify({ ...PKG, ...changes });

// fails if: a new script runs the whole suite, or a production dependency reaches the app without its images
test("package.json is judged by what changed in it", () => {
  const before = JSON.stringify(PKG);
  assert.equal(packageChange(before, edited({ scripts: { a: "2", b: "3" } })), "none");
  assert.equal(packageChange(before, edited({ devDependencies: { vitest: "2" } })), "dev");
  assert.equal(packageChange(before, edited({ dependencies: { hono: "2" } })), "production");
  assert.equal(packageChange(before, edited({ overrides: { hono: "2" } })), "production");
  assert.equal(packageChange(undefined, before), "production");
  // The root file and a workspace's, from a real tree, with the current content as the base.
  const same = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  assert.deepEqual(names(["package.json"], same), ALWAYS);
  const scriptsOnly = (path) => JSON.stringify({ ...JSON.parse(same(path)), scripts: {} });
  assert.deepEqual(names(["package.json", "apps/web/package.json"], scriptsOnly), ALWAYS);

  const depChanged = (path) => {
    const pkg = JSON.parse(same(path));
    return JSON.stringify({ ...pkg, dependencies: { ...pkg.dependencies, gone: "1" } });
  };
  const production = names(["apps/web/package.json"], depChanged);
  assert.ok(production.includes("images") && production.includes("e2e") && production.includes("test apps/web"));
  assert.ok(!production.includes("test apps/api"));
  const devChanged = (path) => {
    const pkg = JSON.parse(same(path));
    return JSON.stringify({ ...pkg, devDependencies: { ...pkg.devDependencies, gone: "1" } });
  };
  const dev = names(["apps/web/package.json"], devChanged);
  assert.ok(dev.includes("test apps/web") && !dev.includes("images") && !dev.includes("e2e"));
});

// fails if: the mutation run overlaps anything (it rewrites the sources), or the suites crowd the shared machine
test("steps overlap only where they share nothing", () => {
  const steps = fullPlan(root);
  const phaseOf = (name) => steps.find((step) => step.name === name)?.phase;
  for (const name of ["test:mutation:changed", "install", "images", "e2e"])
    assert.equal(phaseOf(name), undefined, name);
  assert.equal(phaseOf("static"), "checks");
  assert.equal(phaseOf("test apps/web"), "tests");
  assert.equal(phaseLimit("tests", 16), 2);
  assert.equal(phaseLimit("checks", 16), 8);
  assert.equal(phaseLimit("checks", 1), 1);
  assert.equal(phaseLimit(undefined, 16), 1);
});

// fails if: a compose change is tested on the shared infrastructure, which does not have it
test("only compose and docker/ ask for infrastructure of their own", () => {
  assert.equal(touchesCompose(["compose.yaml"]), true);
  assert.equal(touchesCompose(["docker/postgres/init.sql", "docs/x.md"]), true);
  assert.equal(touchesCompose(["apps/web/compose.yaml", "docs/compose.yaml"]), false);
});
