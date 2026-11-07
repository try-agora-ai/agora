// What `bun run ci:local` runs for a diff (#818). Some steps always run, because a pull request breaks things it does
// not touch (lint of #743, the script test of #722). Tests follow what the diff can reach, and a path no rule knows runs
// every package's tests. Images follow the diff; journeys run only at night until dedicated CI is ready (#842, ADR-0092),
// and so does the mutation, over what entered development since the last green night (#1013, ADR-0114).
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

/** How many steps of a phase run at once. Steps with no phase, or in different ones, never overlap. */
export function phaseLimit(phase, cpus = availableParallelism()) {
  if (phase === "tests") return TESTS_AT_ONCE;
  return phase ? Math.max(1, Math.floor(cpus / 2)) : 1;
}

function stepsFor({ tests, build, architecture, rust, images, e2e, mutationSince }, workspaces) {
  const run = (name, ...args) => ({ name, command: ["bun", "run", ...(args.length ? args : [name])] });
  const steps = [
    { name: "install", command: ["bun", "install", "--frozen-lockfile"] },
    { name: "audit", command: ["bun", "audit", "--prod", "--audit-level=high"], phase: "checks" },
    {
      name: "static",
      command: ["bash", "-c", staticChecks.map((name) => `bun run ${name}`).join(" && ")],
      phase: "checks",
    },
    { ...run("typecheck"), phase: "checks" },
    { ...run("test:scripts"), phase: "checks", transient: TIMEOUTS_UNDER_LOAD },
  ];
  if (architecture) steps.push({ ...run("architecture", "arch:validate"), phase: "checks" });
  for (const { dir, name, hasTests } of workspaces) {
    if (tests.has(dir) && hasTests) {
      steps.push({ ...run(`test ${dir}`, "--filter", name, "test"), phase: "tests", transient: TIMEOUTS_UNDER_LOAD });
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
 * @param {{ mutationSince?: string }} [options] the commit the mutation starts from: the last green night's
 */
export function fullPlan(root, { mutationSince } = {}) {
  const workspaces = readWorkspaces(root);
  return stepsFor(
    {
      tests: new Set(workspaces.map(({ dir }) => dir)),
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
  const need = { tests: new Set(), build: false, architecture: false, rust: false, images: false, e2e: new Set() };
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
    if (NO_RUNTIME_EFFECT.some((rule) => rule.test(file))) continue;
    const packageFile = file.match(PACKAGE_FILE);
    if (file === "bun.lock") {
      allTests();
      productionDependency();
    } else if (packageFile && existsSync(join(root, file))) {
      const change = packageChange(baseVersion(file), readFileSync(join(root, file), "utf8"));
      if (change === "none") continue;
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
  // The permissions demo uses the Connections the Library demo creates on the same stack (#839).
  if (need.e2e.has("permissoes-e-gate.spec.ts")) addSpecs(["library-na-room.spec.ts"]);
  // #842, ADR-0092: retain the map selection and Library prerequisite for the return of e2e to PRs.
  need.e2e.clear();
  return stepsFor(need, workspaces);
}

/** Compose changed: the run brings up the diff's own infrastructure instead of the shared one. */
export function touchesCompose(files) {
  return files.some((file) => INFRASTRUCTURE.test(file));
}
