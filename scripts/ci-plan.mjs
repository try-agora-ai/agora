// What `bun run ci:local` runs for a diff (#818). Some steps always run, because a pull request breaks things it does
// not touch (lint of #743, the script test of #722). Tests follow what the diff can reach, and a path no rule knows runs
// every package's tests. Images follow the diff; journeys run only at night until dedicated CI is ready (#842, ADR-0092),
// and so does the mutation, over what entered development since its own baseline (#1013, ADR-0114).
import { execFileSync } from "node:child_process";
import { existsSync, globSync, readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { basename, dirname, join } from "node:path";
import { staticChecks } from "./verify.mjs";
import { RUST_COMMAND } from "./verify-changed.mjs";

/** Nothing the app runs reads these; the steps that always run cover them. */
const NO_RUNTIME_EFFECT = [
  /^(docs|plans|journeys|design|experiments)\//,
  /^[^/]+\.md$/,
  // Only the top of a workspace: apps/run-worker/help/*.md goes into the worker's image and answers people (#779).
  /^(apps|packages)\/[^/]+\/(README|AGENTS|CLAUDE)\.md$/,
  /^\.(github|githooks|agents|claude|codex)\//,
  /^(biome|knip)\.json$/,
  /^skills-lock\.json$/,
  /^stryker\.config\.mjs$/,
  /^e2e\/(quarantine\.txt|spec-map\.json)$/,
  /^e2e\/support\/[^/]+\.test\.ts$/,
];
/**
 * Tests that read the repository from disk instead of importing it, and what they read (#1093). No package depends on
 * what they read, so the dependency graph alone would let a change there pass untested; when one does, only these test
 * files of the package run, unless its whole suite already does. `onlyFiles`: it uses no database, so it skips the minute
 * the package's configuration spends preparing them. `readsScripts`: it runs a package.json's scripts, so a change to
 * them alone, which runs nothing else, runs it. ci-plan.test.mjs fails on a test that reads outside its workspace
 * without being here.
 */
/**
 * The files of `folders` with these extensions. Some guards leave out the TypeScript tests, as their own `TEST` pattern
 * does (`.test.ts`, `.test.tsx`), and none reads Markdown or Rust.
 */
const sources = (folders, extensions, { tests }) =>
  new RegExp(`^(${folders.join("|")})/.*\\.(${extensions.join("|")})$${tests ? "" : "(?<!\\.test\\.tsx?)"}`);
const CODE = ["ts", "tsx", "mts", "js", "mjs"];

export const READERS = [
  // The guards of ADR-0010, ADR-0020, ADR-0024 and of #18 and #19 look for writes and imports in these folders.
  {
    test: "packages/domain/src/adapters/better-auth/only-adapter-imports.unit.test.ts",
    reads: sources(["apps", "packages", "scripts", "tests"], CODE, { tests: true }),
    onlyFiles: true,
  },
  {
    test: "packages/domain/src/adapters/pi/only-adapter-imports.unit.test.ts",
    reads: sources(["apps", "packages", "scripts", "tests"], CODE, { tests: true }),
    onlyFiles: true,
  },
  // #1325: a plan's numbers are written only in the plan catalog (ADR-0149).
  {
    test: "packages/domain/src/modules/billing/plan-catalog.unit.test.ts",
    reads: sources(["apps", "packages"], CODE, { tests: false }),
    onlyFiles: true,
  },
  {
    test: "packages/domain/src/modules/rooms/only-append-event-writes.unit.test.ts",
    reads: sources(["apps", "packages", "rust", "scripts"], [...CODE, "sql"], { tests: false }),
    onlyFiles: true,
  },
  {
    test: "packages/domain/src/modules/runs/only-check-before-post.unit.test.ts",
    reads: sources(["apps", "packages"], CODE, { tests: false }),
    onlyFiles: true,
  },
  {
    test: "packages/domain/src/no-hard-delete.unit.test.ts",
    reads: sources(["apps", "packages", "scripts"], [...CODE, "sql"], { tests: false }),
    onlyFiles: true,
  },
  // #1309: it runs the migration that moved agents off the retired models against the API's database.
  {
    test: "apps/api/src/routes/agents.routes.int.test.ts",
    reads: /^packages\/domain\/migrations\/0099_retired_models_move\.sql$/,
  },
  // #1356: it runs each `ops:*` script of the root package, through the API package's script, as the operator does.
  { test: "apps/api/src/operator-commands.int.test.ts", reads: /^(apps\/api\/)?package\.json$/, readsScripts: true },
  // #173: it starts the API as its image runs it.
  { test: "apps/run-worker/src/telemetry.int.test.ts", reads: /^apps\/api\// },
  // It lints probe workflows with the rules of biome.json. #1280: it runs Biome, no database.
  { test: "apps/run-worker/src/workflow-imports.unit.test.ts", reads: /^biome\.json$/, onlyFiles: true },
  // The pins of the root catalog: a change to them is a production change, which already runs every package's tests.
  { test: "apps/run-worker/src/workflows/replay.wf.test.ts", reads: /^package\.json$/ },
];
const IMAGES_ONLY = /(^|\/)Dockerfile[^/]*$|(^|\/)nginx|^\.dockerignore$|^scripts\/(smoke|copy-package-closure)/;
const INFRASTRUCTURE = /^compose\.ya?ml$|^docker\//;
const TEST_FILE = /\.(test|spec)\.tsx?$/;
const PACKAGE_FILE = /^(?:(apps|packages)\/[^/]+\/)?package\.json$/;
const TIMEOUTS_UNDER_LOAD = { again: /Test timed out|EADDRINUSE/, real: /AssertionError|Expected|expected .* to / };
// Test suites run in pairs: they use the same Postgres and more at once times out on a machine shared with the authors.
const TESTS_AT_ONCE = 2;

function readWorkspaces(root) {
  const { workspaces } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  return globSync(
    workspaces.packages.map((pattern) => `${pattern}/package.json`),
    { cwd: root },
  )
    .sort()
    .map((path) => {
      const pkg = JSON.parse(readFileSync(join(root, path), "utf8"));
      const kinds = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];
      return {
        dir: dirname(path),
        name: pkg.name,
        hasTests: Boolean(pkg.scripts?.test),
        dependsOn: kinds.flatMap((kind) => Object.keys(pkg[kind] ?? {})),
      };
    });
}

/** The workspace and everything that reaches it through dependencies: apps/web imports @agora/api (#665, #718). */
function withDependents(dir, workspaces) {
  const affected = new Set([dir]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const each of workspaces) {
      if (affected.has(each.dir)) continue;
      const names = workspaces.filter(({ dir: other }) => affected.has(other)).map(({ name }) => name);
      if (each.dependsOn.some((name) => names.includes(name))) {
        affected.add(each.dir);
        grew = true;
      }
    }
  }
  return affected;
}

/**
 * A package.json is edited for its scripts as often as for its dependencies, and only the second can break the app.
 * Everything that is neither a script nor a dev dependency counts as production, the catalog included: it holds both.
 *
 * @returns {"none" | "dev" | "production"}
 */
export function packageChange(before, after) {
  if (before === undefined) return "production";
  const without = (text, ...keys) => {
    const copy = JSON.parse(text);
    for (const key of keys) delete copy[key];
    return JSON.stringify(copy);
  };
  if (without(before, "scripts") === without(after, "scripts")) return "none";
  return without(before, "scripts", "devDependencies") === without(after, "scripts", "devDependencies")
    ? "dev"
    : "production";
}

/** Whether the `scripts` of a package.json differ between two versions of it. */
function scriptsChanged(before, after) {
  if (before === undefined) return true;
  return JSON.stringify(JSON.parse(before).scripts) !== JSON.stringify(JSON.parse(after).scripts);
}

/** How many steps of a phase run at once. Steps with no phase, or in different ones, never overlap. */
export function phaseLimit(phase, cpus = availableParallelism()) {
  if (phase === "tests") return TESTS_AT_ONCE;
  return phase ? Math.max(1, Math.floor(cpus / 2)) : 1;
}

/** Journeys that use what others create on the same stack, so they run with them (#839, scripts/e2e-shards.mjs). */
export const E2E_PREREQUISITES = {
  // The permissions demo uses the Connections the Library demo creates.
  "permissoes-e-gate.spec.ts": ["library-na-room.spec.ts"],
};

/** One job for the readers of a workspace; with no database when none of them needs one. */
function readersStep({ dir, name }, chosen) {
  const light = chosen.every(({ onlyFiles }) => onlyFiles);
  const files = chosen.map(({ test }) => test.slice(dir.length + 1)).sort();
  // #1280: Vitest itself, not the package's `test` script, which may prepare Temporal's server first (run-worker).
  const command = light
    ? ["bun", "run", "--cwd", dir, "vitest", "run", "--config", "../../tests/vitest.files.config.ts", ...files]
    : ["bun", "run", "--filter", name, "test", ...files];
  return {
    name: `readers ${dir}`,
    command,
    phase: light ? "checks" : "tests",
    transient: TIMEOUTS_UNDER_LOAD,
  };
}

/**
 * #1280: the guards of these workspaces, the readers that use no database, one job per workspace that has them. A
 * pull request whose plan has a package's whole suite, which runs only in the full suite (ci-matrix.mjs), runs these
 * instead, so it cannot merge past a guard of the package it changed.
 *
 * @param {string[]} dirs workspaces, as their folder
 * @param {string} root
 */
export function guardSteps(dirs, root) {
  return readWorkspaces(root)
    .filter(({ dir }) => dirs.includes(dir))
    .flatMap((workspace) => {
      const guards = READERS.filter(({ test, onlyFiles }) => onlyFiles && test.startsWith(`${workspace.dir}/`));
      return guards.length ? [readersStep(workspace, guards)] : [];
    });
}

function stepsFor({ tests, readers, build, architecture, rust, images, e2e, mutationSince }, workspaces) {
  const run = (name, ...args) => ({ name, command: ["bun", "run", ...(args.length ? args : [name])] });
  const steps = [
    { name: "install", command: ["bun", "install", "--frozen-lockfile"] },
    // #1139: alone, before any step starts Temporal's server, so no test spends the binary's download in its own time.
    run("temporal", "temporal:prepare"),
    {
      name: "audit",
      // #1124: picomatch <= 4.0.7 has no published fix; the founder authorized this single exception on 2026-11-17.
      // #1125 removes it when picomatch publishes the fix.
      command: ["bun", "audit", "--prod", "--audit-level=high", "--ignore", "GHSA-fc5q-39xc-vjpf"],
      phase: "checks",
    },
    {
      name: "static",
      command: ["bash", "-c", staticChecks.map((name) => `bun run ${name}`).join(" && ")],
      phase: "checks",
    },
    { ...run("typecheck"), phase: "checks" },
    { ...run("test:scripts"), phase: "checks", transient: TIMEOUTS_UNDER_LOAD },
  ];
  if (architecture) steps.push({ ...run("architecture", "arch:validate"), phase: "checks" });
  // #1136: alone, with no phase. Its start-up imports need CPU, and beside the other script tests they ran past its 60 s
  // under load (#859). It follows test:scripts, so it runs on every diff, and gets no retry.
  steps.push(run("test:latency-startup"));
  for (const { dir, name, hasTests } of workspaces) {
    if (!hasTests) continue;
    if (tests.has(dir)) {
      steps.push({ ...run(`test ${dir}`, "--filter", name, "test"), phase: "tests", transient: TIMEOUTS_UNDER_LOAD });
    } else if (readers.get(dir)?.size) {
      steps.push(readersStep({ dir, name }, [...readers.get(dir)]));
    }
  }
  if (rust) {
    // The Core's tests start a real Core, which may not answer in time under load.
    steps.push({
      name: "rust",
      command: ["bash", "-c", RUST_COMMAND],
      phase: "tests",
      transient: { again: /DidNotAnswer/, real: /assertion .*failed|left: / },
    });
  }
  // Alone: it rewrites the sources while it runs. ADR-0114: only the nightly run asks for it.
  if (mutationSince) steps.push({ name: "mutation", command: ["node", "scripts/mutation-nightly.mjs", mutationSince] });
  if (build) steps.push({ ...run("build"), phase: "build" });
  if (build && tests.has("apps/web")) steps.push({ ...run("check:bundle"), phase: "build" });
  if (images) steps.push({ name: "images", command: ["./scripts/smoke-images.sh"] });
  if (e2e === true) steps.push(run("e2e", "test:e2e"));
  else if (e2e.size) steps.push(run("e2e", "test:e2e", ...[...e2e].sort()));
  return steps;
}

/**
 * The whole suite, for the nightly run.
 *
 * @param {string} root
 * @param {{ mutationSince?: string }} [options] the commit the mutation starts from: its baseline's
 */
export function fullPlan(root, { mutationSince } = {}) {
  const workspaces = readWorkspaces(root);
  return stepsFor(
    {
      tests: new Set(workspaces.map(({ dir }) => dir)),
      readers: new Map(),
      build: true,
      architecture: true,
      rust: true,
      images: true,
      e2e: true,
      mutationSince,
    },
    workspaces,
  );
}

const IMPORT = /from "(\.[^"]+\.ts)"/g;

/** The specs that import a helper, directly or through others: a shared helper reaches only those journeys. */
function specsUsing(file, root) {
  const sources = globSync(["e2e/*.spec.ts", "e2e/support/*.ts"], { cwd: root });
  const imports = new Map(
    sources.map((source) => [
      source,
      [...readFileSync(join(root, source), "utf8").matchAll(IMPORT)].map(([, path]) => join(dirname(source), path)),
    ]),
  );
  const reached = new Set([file]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [source, targets] of imports) {
      if (!reached.has(source) && targets.some((target) => reached.has(target))) {
        reached.add(source);
        grew = true;
      }
    }
  }
  return [...reached].filter((path) => path.endsWith(".spec.ts")).map((path) => basename(path));
}

const committedVersion = (root) => (path) => {
  try {
    return execFileSync("git", ["show", `origin/development:${path}`], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return undefined;
  }
};

/**
 * @param {string[]} files what the diff changed
 * @param {string} root the tree of the commit being checked
 * @param {(path: string) => string | undefined} [baseVersion] a file's content on the base branch
 */
export function ciPlan(files, root, baseVersion = committedVersion(root)) {
  // An empty diff is not a reason to run less: the list of files may simply be wrong.
  if (files.length === 0) return fullPlan(root).filter(({ name }) => name !== "e2e");
  const workspaces = readWorkspaces(root);
  const map = JSON.parse(readFileSync(join(root, "e2e/spec-map.json"), "utf8"));
  const need = {
    tests: new Set(),
    readers: new Map(),
    build: false,
    architecture: false,
    rust: false,
    images: false,
    e2e: new Set(),
  };
  const allTests = () => {
    for (const { dir } of workspaces) need.tests.add(dir);
  };
  const addSpecs = (specs) => {
    for (const spec of specs) if (existsSync(join(root, "e2e", spec))) need.e2e.add(spec);
  };
  /** A change the app runs: its build, the journeys of its areas and the smoke journeys. */
  const runtimeChange = (file) => {
    need.build = true;
    addSpecs(map.smoke);
    for (const { paths, specs } of map.areas) {
      if (paths.some((path) => new RegExp(path).test(file))) addSpecs(specs);
    }
  };
  const productionDependency = () => {
    need.build = true;
    need.images = true;
    addSpecs(map.smoke);
  };
  for (const file of files) {
    const packageFile = file.match(PACKAGE_FILE);
    const current = packageFile && existsSync(join(root, file)) ? readFileSync(join(root, file), "utf8") : undefined;
    const change = current === undefined ? undefined : packageChange(baseVersion(file), current);
    for (const reader of READERS) {
      if (!reader.reads.test(file)) continue;
      // Its scripts are not what a reader reads, but for the one that says it runs them and only when they changed.
      if (change === "none" && !(reader.readsScripts && scriptsChanged(baseVersion(file), current))) continue;
      // A tree without the reader's package has no reader to run.
      const owner = workspaces.find((workspace) => reader.test.startsWith(`${workspace.dir}/`));
      if (owner) need.readers.set(owner.dir, (need.readers.get(owner.dir) ?? new Set()).add(reader));
    }
    if (change === "none") continue;
    if (NO_RUNTIME_EFFECT.some((rule) => rule.test(file))) continue;
    if (file === "bun.lock") {
      allTests();
      productionDependency();
    } else if (change) {
      if (packageFile[1]) for (const dir of withDependents(dirname(file), workspaces)) need.tests.add(dir);
      else allTests();
      if (change === "production") productionDependency();
    } else if (INFRASTRUCTURE.test(file)) {
      allTests();
      productionDependency();
    } else if (IMAGES_ONLY.test(file)) {
      need.images = true;
    } else if (file.startsWith("architecture/")) {
      need.architecture = true;
    } else if (file.startsWith("scripts/")) {
      // test:scripts always runs.
    } else if (/^e2e\/[^/]+\.spec\.ts$/.test(file)) {
      addSpecs([basename(file)]);
    } else if (/^e2e\/support\//.test(file)) {
      addSpecs(specsUsing(file, root));
    } else if (file.startsWith("e2e/")) {
      addSpecs(map.smoke);
    } else if (file.startsWith("rust/")) {
      need.rust = true;
      runtimeChange(file);
    } else {
      const workspace = workspaces.find(({ dir }) => file.startsWith(`${dir}/`));
      if (!workspace) {
        // No rule knows it. It may reach anything, so every package's tests run, but it does not ask for the slow part.
        allTests();
        need.rust = true;
        runtimeChange(file);
      } else if (TEST_FILE.test(file)) {
        need.tests.add(workspace.dir);
      } else {
        for (const dir of withDependents(workspace.dir, workspaces)) need.tests.add(dir);
        runtimeChange(file);
      }
    }
  }
  for (const [spec, before] of Object.entries(E2E_PREREQUISITES)) if (need.e2e.has(spec)) addSpecs(before);
  // #842, ADR-0092: retain the map selection and Library prerequisite for the return of e2e to PRs.
  need.e2e.clear();
  return stepsFor(need, workspaces);
}

/** Compose changed: the run brings up the diff's own infrastructure instead of the shared one. */
export function touchesCompose(files) {
  return files.some((file) => INFRASTRUCTURE.test(file));
}
