import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { globSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ciPlan, fullPlan, packageChange, phaseLimit, READERS, touchesCompose } from "./ci-plan.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const plan = (files, baseVersion = () => undefined) => ciPlan(files, root, baseVersion);
const names = (files, baseVersion) => plan(files, baseVersion).map(({ name }) => name);
const ALWAYS = ["install", "temporal", "audit", "static", "typecheck", "test:scripts", "test:latency-startup"];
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

// fails if: a path-selected PR still executes journeys while the dedicated CI server is not ready (#842, ADR-0092)
test('path plans omit e2e: founder decision "vamo tirar a necessidade de fazer e2e toda hora" (#842)', () => {
  for (const files of [
    ["apps/web/src/App.tsx"],
    ["apps/api/src/deps.ts"],
    ["packages/domain/src/modules/policy/can-read-room.ts"],
    ["rust/crates/core/src/index.rs"],
    ["e2e/permissoes-e-gate.spec.ts"],
    ["e2e/support/linear-tool.ts"],
    ["e2e/global-setup.ts"],
    ["bun.lock"],
    ["compose.yaml"],
    ["new/x"],
    [],
  ]) {
    lacks(files, "e2e");
  }
  assert.deepEqual(fullPlan(root).find(({ name }) => name === "e2e")?.command, ["bun", "run", "test:e2e"]);
});

// fails if: a pull request runs, or waits for, the mutation of its diff: it runs only at night (#1013, ADR-0114)
test("no pull request plan mutates, and the nightly mutates what entered since its baseline", () => {
  for (const files of [
    ["apps/api/src/deps.ts"],
    ["packages/domain/src/modules/policy/can-read-room.ts"],
    ["apps/web/src/App.tsx"],
    ["bun.lock"],
    ["stryker.config.mjs"],
    ["new/x"],
    [],
  ]) {
    assert.ok(!names(files).some((name) => /mutation/.test(name)), `${files}: ${names(files)}`);
  }
  assert.ok(!fullPlan(root).some(({ name }) => /mutation/.test(name)));
  const nightly = fullPlan(root, { mutationSince: "1a2b3c" });
  assert.deepEqual(nightly.find(({ name }) => name === "mutation")?.command, [
    "node",
    "scripts/mutation-nightly.mjs",
    "1a2b3c",
  ]);
  // It rewrites the sources: it runs after the tests and before the build reads them.
  const order = nightly.map(({ name }) => name);
  assert.ok(order.indexOf("mutation") > order.indexOf("test apps/api"), `${order}`);
  assert.ok(order.indexOf("mutation") < order.indexOf("build"), `${order}`);
});

// fails if: a pull request can skip a step that catches what it did not touch: lint of an untouched file (#743), a
// script test broken by the web (#722)
test("every diff runs lint, types and script tests", () => {
  for (const files of [["docs/REVIEW.md"], ["scripts/verify.mjs"], ["apps/web/src/App.tsx"], ["rust/Cargo.toml"]]) {
    has(files, ...ALWAYS);
  }
  const lint = plan(["docs/REVIEW.md"])
    .find(({ name }) => name === "static")
    .command.join(" ");
  assert.match(lint, /bun run lint/);
});

// fails if: the latency lab's start-up proof goes back to sharing the CPUs with the parallel script tests, where its 60 s
// limit runs out under load (#859, #1136), runs on only some diffs, or gets a retry instead
test("the latency lab start-up proof runs alone, after the parallel script tests, on every diff", () => {
  for (const files of [["docs/REVIEW.md"], ["experiments/latency-lab/run.mjs"], ["apps/web/src/App.tsx"], []]) {
    const steps = plan(files);
    const proof = steps.find(({ name }) => name === "test:latency-startup");
    assert.deepEqual(proof?.command, ["bun", "run", "test:latency-startup"], `${files}`);
    assert.equal(proof.phase, undefined);
    assert.equal(proof.transient, undefined);
    const at = (name) => steps.findIndex((step) => step.name === name);
    assert.ok(at("test:scripts") < at("test:latency-startup"), `${files}`);
  }
  const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  // #1139: it prepares Temporal's binaries first, so the proof never spends their download.
  assert.equal(
    scripts["test:latency-startup"],
    "bun run temporal:prepare && node --test experiments/latency-lab/startup.test.mjs",
  );
  const parallel = [...scripts["test:scripts"].matchAll(/"([^"]+)"/g)].flatMap(([, pattern]) =>
    globSync(pattern, { cwd: root }),
  );
  assert.ok(!parallel.includes("experiments/latency-lab/startup.test.mjs"), parallel.join(", "));
  assert.ok(parallel.includes("experiments/latency-lab/metrics.test.mjs"), parallel.join(", "));
  assert.ok(parallel.includes("experiments/latency-lab/run-start.test.mjs"), parallel.join(", "));
  assert.match(scripts.test, /^bun run test:scripts && bun run test:latency-startup && /);
});

// fails if: the audit silences an advisory beyond the one the founder authorized while it has no published fix (#1124,
// removed by #1125), or stops failing on high severity
test("the audit fails on high severity and ignores only the picomatch advisory without a published fix", () => {
  assert.deepEqual(plan(["docs/REVIEW.md"]).find(({ name }) => name === "audit")?.command, [
    "bun",
    "audit",
    "--prod",
    "--audit-level=high",
    "--ignore",
    "GHSA-fc5q-39xc-vjpf",
  ]);
});

// fails if: a documentation diff pays for package tests, a build, images or e2e
test("a documents-only diff takes the light path", () => {
  assert.deepEqual(names(["docs/REVIEW.md", "README.md", "apps/web/AGENTS.md", "plans/x.md"]), ALWAYS);
});

// fails if: suspending e2e also removes runtime builds or starts building images for every source change
test("runtime changes keep their build and package tests without e2e", () => {
  for (const file of ["apps/web/src/App.tsx", "apps/api/src/deps.ts", "packages/domain/src/x.ts", "rust/x.rs"]) {
    has([file], "build");
    lacks([file], "e2e", "images");
  }
  has(["rust/crates/core/src/index.rs"], "rust");
  assert.deepEqual(names(["apps/web/src/App.tsx"]), [
    "install",
    "temporal",
    "audit",
    "static",
    "typecheck",
    "test:scripts",
    "test:latency-startup",
    "test apps/web",
    "readers packages/domain",
    "build",
    "check:bundle",
  ]);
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

// fails if: a change to Manage → Runs leaves out the journeys that open it, and a read the fake API of library-reflow
// does not script turns development red only at night (#1421, after #1405 added the Tool requests section there)
test("a change to Manage → Runs maps to every journey that opens it", () => {
  const journeysFor = (file) =>
    MAP.areas.filter(({ paths }) => paths.some((path) => new RegExp(path).test(file))).flatMap(({ specs }) => specs);
  for (const file of [
    "apps/web/src/components/agora/workspace-runs.tsx",
    "apps/web/src/components/agora/pending-tool-requests.tsx",
    "apps/web/src/screens/ManageArea.tsx",
    "apps/web/src/screens/Manage.runs.test.tsx",
    "apps/web/src/lib/api.ts",
  ]) {
    const journeys = new Set([...SMOKE, ...journeysFor(file)]);
    for (const spec of [
      "library-reflow.spec.ts",
      "reflow-320.spec.ts",
      "permissoes-e-gate.spec.ts",
      "room-viva.spec.ts",
      "sidebar-navigation.spec.ts",
    ]) {
      assert.ok(journeys.has(spec), `${file} must map to ${spec}: ${[...journeys]}`);
    }
  }
});

// fails if: a change to the web's API client, in any of its files, leaves out a journey that answers the API itself
// (#1366, #1421, #1430: each time a new read in another area turned development red only on the push)
test("a change to the web's API client maps to every fake-API journey", () => {
  const journeysFor = (file) =>
    MAP.areas.filter(({ paths }) => paths.some((path) => new RegExp(path).test(file))).flatMap(({ specs }) => specs);
  for (const file of [
    "apps/web/src/lib/api.ts",
    "apps/web/src/lib/room-memory.ts",
    "apps/web/src/lib/reply-ratings.ts",
    "apps/web/src/lib/a-new-client-file.ts",
  ]) {
    const journeys = new Set(journeysFor(file));
    for (const spec of ["library-reflow.spec.ts", "web-chunks.spec.ts", "reflow-320.spec.ts"]) {
      assert.ok(journeys.has(spec), `${file} must map to ${spec}: ${[...journeys]}`);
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

// fails if: a change escapes the tests that read it from disk instead of importing it: the guards of packages/domain
// look for writes and imports across the repository, and no package depends on what they read (#1093)
test("a change selects the tests that read it from disk, though no package depends on it", () => {
  // packages/domain depends on none of these, and its guards read them all.
  for (const file of [
    "scripts/backfill.mjs",
    "apps/web/src/App.tsx",
    "apps/connectors/src/db/x.ts",
    "rust/crates/core/migrations/0009_x.sql",
  ]) {
    has([file], "readers packages/domain");
    lacks([file], "test packages/domain");
  }
  assert.deepEqual(plan(["scripts/backfill.mjs"]).find(({ name }) => name === "readers packages/domain")?.command, [
    "bun",
    "run",
    "--cwd",
    "packages/domain",
    "vitest",
    "run",
    "--config",
    "../../tests/vitest.files.config.ts",
    "src/adapters/better-auth/only-adapter-imports.unit.test.ts",
    "src/adapters/pi/only-adapter-imports.unit.test.ts",
    "src/modules/rooms/only-append-event-writes.unit.test.ts",
    "src/no-hard-delete.unit.test.ts",
  ]);
  // The guards leave out only TypeScript tests, as their own patterns do: a script's test or a SQL file named .test is
  // still read.
  const domainReaders = (file) =>
    plan([file])
      .find(({ name }) => name === "readers packages/domain")
      ?.command.filter((arg) => arg.startsWith("src/"));
  assert.deepEqual(domainReaders("scripts/backfill.test.mjs"), [
    "src/adapters/better-auth/only-adapter-imports.unit.test.ts",
    "src/adapters/pi/only-adapter-imports.unit.test.ts",
    "src/modules/rooms/only-append-event-writes.unit.test.ts",
    "src/no-hard-delete.unit.test.ts",
  ]);
  assert.deepEqual(domainReaders("rust/crates/core/migrations/0009_x.test.sql"), [
    "src/modules/rooms/only-append-event-writes.unit.test.ts",
  ]);
  assert.deepEqual(domainReaders("apps/web/src/x.test.tsx"), [
    "src/adapters/better-auth/only-adapter-imports.unit.test.ts",
    "src/adapters/pi/only-adapter-imports.unit.test.ts",
  ]);
  // The worker's trace test starts the API as its image runs it; the worker does not depend on the API.
  has(["apps/api/src/deps.ts"], "readers apps/run-worker", "readers packages/domain");
  // biome.json holds the rule that the worker's lint probe proves.
  has(["biome.json"], "readers apps/run-worker");
  // The guards read only files, so they skip the minute the domain's configuration spends preparing databases; the
  // trace test needs the worker's own configuration, Postgres and Redis.
  assert.equal(plan(["scripts/backfill.mjs"]).find(({ name }) => name === "readers packages/domain")?.phase, "checks");
  assert.deepEqual(plan(["apps/api/src/deps.ts"]).find(({ name }) => name === "readers apps/run-worker")?.command, [
    "bun",
    "run",
    "--filter",
    "@agora/run-worker",
    "test",
    "src/telemetry.int.test.ts",
  ]);
  // A package whose whole suite runs does not run its readers a second time.
  lacks(["packages/domain/src/x.ts"], "readers packages/domain");
});

// fails if: a test starts reading another folder from disk and nobody declares what it reads, so its changes escape it.
// It finds the reads written as `new URL("../…", import.meta.url)`, the form every such test uses today; a path built
// another way (path.resolve, a helper) is not found.
test("every test that reads outside its workspace is declared, and every declared one reads outside it", () => {
  const URL_IN_SOURCE = /new URL\(\s*"(\.\.?\/[^"]*)",\s*import\.meta\.url\s*\)/g;
  const outside = globSync(["{apps,packages}/*/src/**/*.test.{ts,tsx}"], { cwd: root, exclude: ["**/node_modules/**"] })
    .filter((file) => {
      const workspace = file.split("/").slice(0, 2).join("/");
      return [...readFileSync(join(root, file), "utf8").matchAll(URL_IN_SOURCE)].some(([, target]) =>
        relative(workspace, join(dirname(file), target)).startsWith(".."),
      );
    })
    .sort();
  assert.deepEqual(outside, [
    "apps/api/src/operator-commands.int.test.ts",
    "apps/api/src/routes/agents.routes.int.test.ts",
    "apps/run-worker/src/telemetry.int.test.ts",
    "apps/run-worker/src/workflow-imports.unit.test.ts",
    "apps/run-worker/src/workflows/replay.wf.test.ts",
    "packages/domain/src/adapters/better-auth/only-adapter-imports.unit.test.ts",
    "packages/domain/src/adapters/pi/only-adapter-imports.unit.test.ts",
    "packages/domain/src/modules/billing/plan-catalog.unit.test.ts",
    "packages/domain/src/modules/rooms/only-append-event-writes.unit.test.ts",
    "packages/domain/src/modules/runs/only-check-before-post.unit.test.ts",
    "packages/domain/src/no-hard-delete.unit.test.ts",
  ]);
  assert.deepEqual(READERS.map(({ test }) => test).sort(), outside);
});

// fails if: every Markdown file counts as a document: the worker's usage guide is what the app answers from (#779, #795)
test("Markdown the app ships is not a document", () => {
  has(["apps/run-worker/help/agents.md"], "test apps/run-worker", "build");
  has(["apps/run-worker/help/README.md"], "test apps/run-worker", "build");
  has(["packages/domain/src/prompts/system.md"], "test packages/domain");
});

// fails if: unknown paths or empty diffs lose any checks besides e2e (#842, ADR-0092)
test("unknown paths and empty diffs keep broad checks without e2e", () => {
  const workspaceTests = fullPlan(root)
    .map(({ name }) => name)
    .filter((name) => name.startsWith("test "));
  for (const file of ["tests/global-setup.ts", ".env.example", "new/x"]) {
    has([file], ...workspaceTests, "rust", "build");
    lacks([file], "images");
    lacks([file], "e2e");
  }
  assert.deepEqual(
    names([]),
    fullPlan(root)
      .filter(({ name }) => name !== "e2e")
      .map(({ name }) => name),
  );
  has(
    [],
    "build",
    "images",
    "rust",
    "architecture",
    ...ALWAYS,
    "check:bundle",
    "test apps/web",
    "test packages/telemetry",
  );
  lacks([], "e2e");
});

// fails if: package tests lose their own suite, or changed specs still execute journeys (#842, ADR-0092)
test("tests select only what they exercise", () => {
  const webTest = names(["apps/web/src/App.test.tsx"]);
  assert.ok(webTest.includes("test apps/web"));
  lacks(["apps/web/src/App.test.tsx"], ...HEAVY);
  lacks(["apps/api/src/x.int.test.ts"], "test apps/web");
  assert.deepEqual(names(["e2e/room-switch.spec.ts"]), ALWAYS);
  lacks(["e2e/gone-long-ago.spec.ts"], "e2e");
});

// fails if: a changed journey or helper resumes e2e before dedicated CI is ready (#842, ADR-0092)
test("permission journeys and shared helpers keep only the always-run checks", () => {
  for (const files of [
    ["e2e/permissoes-e-gate.spec.ts"],
    ["e2e/permissoes-e-gate.spec.ts", "e2e/library-na-room.spec.ts"],
    ["e2e/support/linear-tool.ts"],
    ["e2e/support/config.ts"],
    ["e2e/global-setup.ts"],
  ])
    assert.deepEqual(names(files), ALWAYS);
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
    has([file], "images", "test apps/web", "test packages/domain");
    lacks([file], "e2e");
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
  assert.deepEqual(names(["apps/web/package.json"], scriptsOnly), ALWAYS);
  // #1356: the root's scripts hold the operator commands, whose test runs them; nothing else runs.
  assert.deepEqual(names(["package.json", "apps/web/package.json"], scriptsOnly), [...ALWAYS, "readers apps/api"]);

  const depChanged = (path) => {
    const pkg = JSON.parse(same(path));
    return JSON.stringify({ ...pkg, dependencies: { ...pkg.dependencies, gone: "1" } });
  };
  const production = names(["apps/web/package.json"], depChanged);
  assert.ok(production.includes("images") && !production.includes("e2e") && production.includes("test apps/web"));
  assert.ok(!production.includes("test apps/api"));
  const devChanged = (path) => {
    const pkg = JSON.parse(same(path));
    return JSON.stringify({ ...pkg, devDependencies: { ...pkg.devDependencies, gone: "1" } });
  };
  const dev = names(["apps/web/package.json"], devChanged);
  assert.ok(dev.includes("test apps/web") && !dev.includes("images") && !dev.includes("e2e"));
});

// fails if: a change to an operator command's script alone skips the test that runs every `ops:*` command (#1356)
test("a change to the operator commands' scripts alone runs the test that runs them", () => {
  const same = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const withScript = (path, name, script) => {
    const pkg = JSON.parse(same(path));
    return JSON.stringify({ ...pkg, scripts: { ...pkg.scripts, [name]: script } });
  };
  const operatorReader = (files, baseVersion) =>
    plan(files, baseVersion)
      .find(({ name }) => name === "readers apps/api")
      ?.command.filter((part) => part.endsWith(".test.ts"));
  assert.deepEqual(
    operatorReader(["package.json"], (path) => withScript(path, "ops:feature", "bun run --cwd apps/api elsewhere")),
    ["src/operator-commands.int.test.ts"],
  );
  assert.deepEqual(
    operatorReader(["apps/api/package.json"], (path) => withScript(path, "credits", "node src/elsewhere.ts")),
    ["src/operator-commands.int.test.ts"],
  );
  // Another package's scripts are not what it runs.
  assert.equal(
    operatorReader(["apps/web/package.json"], (path) => withScript(path, "dev", "vite --port 1")),
    undefined,
  );
});

// fails if: a test starts Temporal's server before the binary is in the cache, and spends its download inside its own
// time: 55.8 s of the start-up proof's 60 on the first run after a restart (#1139)
test("Temporal's binary is prepared right after the install, alone, on every plan", () => {
  for (const steps of [ciPlan(["docs/README.md"], root, () => undefined), fullPlan(root)]) {
    const temporal = steps[1];
    assert.equal(steps[0].name, "install");
    assert.deepEqual(temporal, { name: "temporal", command: ["bun", "run", "temporal:prepare"] });
  }
});

// fails if: the mutation run overlaps anything (it rewrites the sources), or the suites crowd the shared machine
test("steps overlap only where they share nothing", () => {
  const steps = fullPlan(root);
  const phaseOf = (name) => steps.find((step) => step.name === name)?.phase;
  const nightly = fullPlan(root, { mutationSince: "abc" });
  assert.equal(nightly.find((step) => step.name === "mutation").phase, undefined);
  for (const name of ["install", "images", "e2e"]) assert.equal(phaseOf(name), undefined, name);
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
