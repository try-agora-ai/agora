// What `bun run ci:local` runs for a diff (#818). Some steps always run, because a pull request breaks things it does
// not touch (lint of #743, the script test of #722). The rest follows what the diff can affect, and a path no rule
// knows selects everything: a wrong guess must cost time, never let a break through.
import { existsSync, globSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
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
  /^e2e\/quarantine\.txt$/,
  /^e2e\/support\/[^/]+\.test\.ts$/,
];
const IMAGES_ONLY = /(^|\/)Dockerfile[^/]*$|(^|\/)nginx|^\.dockerignore$|^scripts\/(smoke|copy-package-closure)/;
const TEST_FILE = /\.(test|spec)\.tsx?$/;
const TIMEOUTS_UNDER_LOAD = { again: /Test timed out|EADDRINUSE/, real: /AssertionError|Expected|expected .* to / };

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

function stepsFor({ tests, build, architecture, rust, images, e2e }, workspaces) {
  const run = (name, ...args) => ({ name, command: ["bun", "run", ...(args.length ? args : [name])] });
  const steps = [
    { name: "install", command: ["bun", "install", "--frozen-lockfile"] },
    { name: "audit", command: ["bun", "audit", "--prod", "--audit-level=high"] },
    { name: "static", command: ["bash", "-c", staticChecks.map((name) => `bun run ${name}`).join(" && ")] },
    run("typecheck"),
    run("test:scripts"),
  ];
  for (const { dir, name, hasTests } of workspaces) {
    if (tests.has(dir) && hasTests) {
      steps.push({ ...run(`test ${dir}`, "--filter", name, "test"), transient: TIMEOUTS_UNDER_LOAD });
    }
  }
  steps.push(run("test:mutation:changed"));
  if (build) steps.push(run("build"));
  if (build && tests.has("apps/web")) steps.push(run("check:bundle"));
  if (architecture) steps.push(run("architecture", "arch:validate"));
  if (rust) {
    // The Core's tests start a real Core, which may not answer in time under load.
    steps.push({
      name: "rust",
      command: ["bash", "-c", RUST_COMMAND],
      transient: { again: /DidNotAnswer/, real: /assertion .*failed|left: / },
    });
  }
  if (images) steps.push({ name: "images", command: ["./scripts/smoke-images.sh"] });
  if (e2e === true) steps.push(run("e2e", "test:e2e"));
  else if (e2e.size) steps.push(run("e2e", "test:e2e", ...[...e2e].map((spec) => spec.slice("e2e/".length))));
  return steps;
}

function everything(workspaces) {
  return {
    tests: new Set(workspaces.map(({ dir }) => dir)),
    build: true,
    architecture: true,
    rust: true,
    images: true,
    e2e: true,
  };
}

/** The whole suite, for the nightly run. */
export function fullPlan(root) {
  const workspaces = readWorkspaces(root);
  return stepsFor(everything(workspaces), workspaces);
}

export function ciPlan(files, root) {
  const workspaces = readWorkspaces(root);
  // An empty diff is not a reason to run less: the list of files may simply be wrong.
  if (files.length === 0) return fullPlan(root);
  const need = { tests: new Set(), build: false, architecture: false, rust: false, images: false, e2e: new Set() };
  const needAllE2e = () => {
    need.e2e = true;
  };
  for (const file of files) {
    if (NO_RUNTIME_EFFECT.some((rule) => rule.test(file))) continue;
    if (IMAGES_ONLY.test(file)) {
      need.images = true;
    } else if (file.startsWith("architecture/")) {
      need.architecture = true;
    } else if (file.startsWith("scripts/")) {
      // test:scripts always runs.
    } else if (/^e2e\/.*\.spec\.ts$/.test(file)) {
      if (need.e2e !== true && existsSync(join(root, file))) need.e2e.add(file);
    } else if (file.startsWith("e2e/")) {
      needAllE2e();
    } else if (file.startsWith("rust/")) {
      need.rust = true;
      need.images = true;
      needAllE2e();
    } else {
      const workspace = workspaces.find(({ dir }) => file.startsWith(`${dir}/`));
      if (!workspace) return fullPlan(root);
      if (TEST_FILE.test(file)) {
        need.tests.add(workspace.dir);
      } else {
        for (const dir of withDependents(workspace.dir, workspaces)) need.tests.add(dir);
        need.build = true;
        need.images = true;
        needAllE2e();
      }
    }
  }
  return stepsFor(need, workspaces);
}

/** Compose changed: the run brings up the diff's own infrastructure instead of the shared one. */
export function touchesCompose(files) {
  return files.some((file) => /^compose\.ya?ml$|^docker\//.test(file));
}
