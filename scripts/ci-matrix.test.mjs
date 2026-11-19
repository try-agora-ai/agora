import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { githubJobs, IMAGE_GROUPS, outputLines, planFor, shellJoin } from "./ci-matrix.mjs";
import { ciPlan } from "./ci-plan.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const jobsFor = (files) => githubJobs(ciPlan(files, root, () => undefined));
const named = (list) => list.map(({ name }) => name);

// fails if: a check that always runs on a pull request loses its job, two of them share one again, or the script tests
// lose the Postgres that scripts/test-global-setup.test.mjs connects to
test("lint, audit, types and the script tests are jobs of their own on every diff", () => {
  const { checks, tests } = jobsFor(["docs/README.md"]);
  assert.deepEqual(named(checks), ["audit", "static", "typecheck"]);
  assert.deepEqual(named(tests), ["test:scripts"]);
  // #1136: the latency lab's start-up proof runs after them, alone on that job's runner.
  assert.equal(tests[0].command, "bun run test:scripts && bun run test:latency-startup");
  assert.equal(tests[0].budget, 5);
});

// fails if: the test matrix stops following what the diff reaches (ci-plan.mjs), or a package's tests share a job
test("the test matrix is the plan's selection, one job per package", () => {
  const { tests } = jobsFor(["apps/web/src/App.tsx"]);
  assert.deepEqual(named(tests), ["test:scripts", "test apps/web"]);
  assert.deepEqual(tests[1].command, "bun run --filter @agora/web test");
  const domain = named(jobsFor(["packages/domain/src/schema.ts"]).tests);
  assert.deepEqual(domain, [
    "test:scripts",
    "test apps/api",
    "test apps/connectors",
    "test apps/run-worker",
    "test apps/web",
    "test packages/domain",
  ]);
});

// fails if: the tests that only read files wait for a database job, or the heavy readers lose their database
test("readers that use no database run with the checks, the others with the tests", () => {
  const light = jobsFor(["apps/api/src/new-file.mjs"]);
  assert.ok(named(light.checks).includes("readers packages/domain"), named(light.checks));
  const heavy = jobsFor(["biome.json"]);
  assert.deepEqual(named(heavy.tests), ["test:scripts", "readers apps/run-worker"]);
});

// fails if: the bundle budget runs without the build it measures, or the build runs on a documents-only diff
test("the build carries the bundle budget, and only when the plan asks for it", () => {
  const web = jobsFor(["apps/web/src/App.tsx"]).checks.find(({ name }) => name === "build");
  assert.equal(web.command, "bun run build && bun run check:bundle");
  const worker = jobsFor(["apps/run-worker/src/main.ts"]).checks.find(({ name }) => name === "build");
  assert.equal(worker.command, "bun run build");
  assert.equal(
    jobsFor(["docs/README.md"]).checks.find(({ name }) => name === "build"),
    undefined,
  );
});

// fails if: Rust, the images or the architecture model run on a diff that cannot reach them, or skip one that can
test("Rust, images and the architecture model follow the plan", () => {
  assert.deepEqual(jobsFor(["docs/README.md"]).images, []);
  assert.equal(jobsFor(["docs/README.md"]).rust, false);
  assert.equal(jobsFor(["rust/crates/core/src/lib.rs"]).rust, true);
  assert.equal(jobsFor(["architecture/model.c4"]).architecture, true);
  assert.deepEqual(jobsFor(["apps/api/Dockerfile"]).images, IMAGE_GROUPS);
  assert.deepEqual(IMAGE_GROUPS, ["api-web", "run-worker", "core-connectors", "credentials"]);
});

// fails if: every job gets the same time budget again, so a slow check hides behind the test suites' limit
test("each job has its own budget", () => {
  const { checks, tests } = jobsFor(["packages/domain/src/schema.ts"]);
  const budget = (list, name) => list.find((job) => job.name === name).budget;
  assert.equal(budget(checks, "audit"), 2);
  assert.equal(budget(checks, "static"), 5);
  assert.equal(budget(checks, "typecheck"), 5);
  assert.equal(budget(checks, "build"), 10);
  assert.equal(budget(tests, "test packages/domain"), 15);
});

// fails if: a push to development runs only what its diff reaches: the whole suite runs before anything reaches main
test("a push to development plans the whole suite, without journeys or mutation", () => {
  const push = githubJobs(planFor({ event: "push", files: ["docs/README.md"], root }));
  assert.equal(push.rust, true);
  assert.equal(push.architecture, true);
  assert.deepEqual(push.images, IMAGE_GROUPS);
  assert.ok(named(push.tests).includes("test packages/domain"));
  const pr = githubJobs(planFor({ event: "pull_request", files: ["docs/README.md"], root }));
  assert.deepEqual(named(pr.tests), ["test:scripts"]);
});

// fails if: an argument with a space or a quote reaches the shell split, as the readers' file lists would
test("commands are quoted for the shell", () => {
  assert.equal(shellJoin(["bun", "run", "lint"]), "bun run lint");
  assert.equal(shellJoin(["bash", "-c", "a && b"]), "bash -c 'a && b'");
  assert.equal(shellJoin(["echo", "it's"]), "echo 'it'\\''s'");
});

// fails if: GitHub reads a matrix or a flag it cannot parse
test("the outputs are one line each, JSON for the lists", () => {
  const lines = outputLines({
    checks: [{ name: "static", command: "bun run lint", budget: 5 }],
    tests: [],
    images: [],
    rust: true,
    architecture: false,
  });
  assert.deepEqual(lines, [
    'checks=[{"name":"static","command":"bun run lint","budget":5}]',
    "tests=[]",
    "images=[]",
    "rust=true",
    "architecture=false",
  ]);
});

// fails if: the job of the script tests loses the Chromium that e2e/support/*.test.ts launch (#1138)
test("the script tests' job installs Chromium before it runs them", () => {
  const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  const tests = workflow.slice(workflow.indexOf("\n  tests:\n"), workflow.indexOf("\n  e2e:\n"));
  const install = tests.indexOf("npx playwright install --only-shell chromium");
  assert.ok(install > 0, "the tests job has no Chromium install");
  assert.match(tests.slice(tests.lastIndexOf("- name:", install), install), /if: matrix\.name == 'test:scripts'/);
  assert.ok(install < tests.indexOf('run: eval "$COMMAND"'), "Chromium is installed after the command runs");
});

// fails if: a pull request writes a cache, which then shadows development's for that branch and is never read by another
// pull request, or a cache step loses the condition that only a push to development seeds it (#1085)
test("only a push to development writes the caches; every other run only reads them", () => {
  const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  assert.match(
    workflow,
    /\nenv:\n(?: {2}#.*\n)* {2}SEED_CACHES: \$\{\{ github\.event_name == 'push' && github\.ref == 'refs\/heads\/development' \}\}\n/,
  );
  const steps = workflow.split("\n      - ").slice(1);
  for (const step of steps.filter((each) => /uses: oven-sh\/setup-bun@/.test(each))) {
    assert.match(step, /\n\s+no-cache: true$/m, "setup-bun saves its cache on a miss, from any event");
  }
  const caches = steps.filter((step) => /uses: (actions\/cache|Swatinem\/rust-cache)[@/]/.test(step));
  assert.ok(caches.length > 0, "the workflow has no cache step");
  for (const step of caches) {
    const what = step.split("\n")[0];
    assert.doesNotMatch(step, /uses: actions\/cache@/, `${what}: restore and save are separate steps`);
    if (/uses: actions\/cache\/save@/.test(step)) assert.match(step, /\n\s+if: env\.SEED_CACHES == 'true'/, what);
    if (/uses: Swatinem\/rust-cache@/.test(step))
      assert.match(step, /\n\s+save-if: \$\{\{ env\.SEED_CACHES == 'true' \}\}/, what);
  }
});

// fails if: a job that starts Temporal's server leaves the binary's download to its first test, or keeps the binary in
// /tmp, which a new runner or a restart starts without (#1139)
test("the jobs that start Temporal's server prepare its binary in the cache directory before their command", () => {
  const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  assert.doesNotMatch(workflow, /\/tmp\/temporal-/);
  const jobs = workflow.split(/\n {2}(?=[\w-]+:\n)/);
  const job = (name) => jobs.find((each) => each.startsWith(`${name}:`));
  const stepsOf = (name) => job(name).split("\n      - ").slice(1);
  for (const [name, command, when] of [
    [
      "tests",
      'run: eval "$COMMAND"',
      "matrix.name == 'test:scripts' || matrix.name == 'test apps/run-worker' || matrix.name == 'test apps/connectors'",
    ],
    ["e2e", "run: bun run test:e2e", undefined],
  ]) {
    const steps = stepsOf(name);
    const at = (pattern) => steps.findIndex((step) => pattern.test(step));
    const restore = at(/uses: actions\/cache\/restore@[\s\S]*path: ~\/\.cache\/agora\/temporal\n/);
    const prepare = at(/\n\s+run: bun run temporal:prepare$/m);
    const save = at(/uses: actions\/cache\/save@[\s\S]*path: ~\/\.cache\/agora\/temporal\n/);
    const run = steps.findIndex((step) => step.includes(command));
    assert.ok(restore >= 0 && restore < prepare && prepare < run, `${name}: restore, prepare, then the command`);
    assert.ok(save > prepare, `${name}: the cache is saved after the preparation`);
    for (const step of [steps[restore], steps[prepare]]) {
      if (when) assert.ok(step.includes(`if: ${when}`), `${name}: ${step.split("\n")[0]}`);
    }
  }
});
