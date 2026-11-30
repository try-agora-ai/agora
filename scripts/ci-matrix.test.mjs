import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  contractConsumers,
  forEvent,
  githubJobs,
  IMAGE_GROUPS,
  matrixFor,
  outputLines,
  packageGuards,
  planFor,
  shellJoin,
} from "./ci-matrix.mjs";
import { ciPlan, READERS } from "./ci-plan.mjs";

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
    "test apps/call-bridge",
    "test apps/connectors",
    "test apps/meeting-gateway",
    "test apps/run-worker",
    "test apps/web",
    "test packages/domain",
  ]);
});

// fails if: the tests that only read files wait for a database job, or the heavy readers lose their database
test("readers that use no database run with the checks, the others with the tests", () => {
  const light = jobsFor(["apps/api/src/new-file.mjs"]);
  assert.ok(named(light.checks).includes("readers packages/domain"), named(light.checks));
  assert.ok(named(jobsFor(["biome.json"]).checks).includes("readers apps/run-worker"));
  const heavy = jobsFor(["apps/api/src/new-file.mjs"]);
  assert.ok(named(heavy.tests).includes("readers apps/run-worker"), named(heavy.tests));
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
  assert.deepEqual(jobsFor(["docs/README.md"]).rust, []);
  assert.deepEqual(named(jobsFor(["rust/crates/core/src/lib.rs"]).rust), ["rust"]);
  assert.equal(jobsFor(["architecture/model.c4"]).architecture, true);
  assert.deepEqual(
    jobsFor(["apps/api/Dockerfile"]).images.map(({ group }) => group),
    IMAGE_GROUPS,
  );
  assert.deepEqual(IMAGE_GROUPS, [
    "api-web",
    "run-worker",
    "core-connectors",
    "credentials",
    "call-bridge",
    "meeting-gateway",
  ]);
});

// fails if: every job gets the same time budget again, so a slow check hides behind the test suites' limit, a budget
// drifts from #1090's, or the timeout stops the job before its budget step can name the slow steps
test("each job has its own budget", () => {
  const { checks, tests } = jobsFor(["packages/domain/src/schema.ts"]);
  const limits = (list, name) => {
    const { budget, timeout } = list.find((job) => job.name === name);
    return { budget, timeout };
  };
  assert.deepEqual(limits(checks, "audit"), { budget: 1, timeout: 3 });
  assert.deepEqual(limits(checks, "static"), { budget: 1, timeout: 3 });
  assert.deepEqual(limits(checks, "typecheck"), { budget: 1, timeout: 3 });
  assert.deepEqual(limits(checks, "build"), { budget: 2, timeout: 4 });
  assert.deepEqual(limits(jobsFor(["apps/api/src/new-file.mjs"]).checks, "readers packages/domain"), {
    budget: 2,
    timeout: 4,
  });
  const full = githubJobs(planFor({ event: "push", files: [], root }));
  assert.deepEqual(limits(full.tests, "test packages/contracts"), { budget: 2, timeout: 4 });
  // #1090: the jobs that do not fit a test shard's budget run in the full suite only, with the measured limit.
  assert.deepEqual(limits(tests, "test:scripts"), { budget: 5, timeout: 7 });
  assert.deepEqual(limits(tests, "test packages/domain"), { budget: 5, timeout: 7 });
  assert.deepEqual(limits(full.rust, "rust"), { budget: 5, timeout: 7 });
  assert.deepEqual(limits(full.images, "images core-connectors"), { budget: 4, timeout: 6 });
});

// fails if: a job that joins the pull request's list keeps its full-suite budget, or the images can only come back all
// together: one line of the list must bring one job back at the pull request's budget
test("a job that joins the pull request's list comes back alone, at the pull request's budget", () => {
  const list = new Set(["static", "rust", "images run-worker", "test apps/web"]);
  const everything = githubJobs(planFor({ event: "push", files: [], root }), list);
  const pr = forEvent(everything, "pull_request", list);
  assert.deepEqual(
    pr.rust.map(({ budget }) => budget),
    [3],
  );
  assert.deepEqual(
    pr.images.map(({ group, budget }) => [group, budget]),
    [["run-worker", 4]],
  );
  assert.deepEqual(
    pr.tests.map(({ name, budget }) => [name, budget]),
    [["test apps/web", 2]],
  );
});

// fails if: a pull request runs a job that does not fit its budget (the founder's decision in #1090: heavy jobs run in
// the full suite of development), drops a job that fits, or a push to development stops running the whole suite
test("a pull request runs only the jobs that fit their budget; a push runs them all", () => {
  const everything = githubJobs(planFor({ event: "push", files: [], root }));
  const pr = forEvent(everything, "pull_request");
  assert.deepEqual(named(pr.checks), ["audit", "static", "typecheck", "build"]);
  assert.deepEqual(named(pr.tests), ["test packages/contracts", "test packages/telemetry"]);
  assert.deepEqual(pr.rust, []);
  assert.deepEqual(pr.images, []);
  assert.equal(pr.architecture, true);
  const readers = forEvent(jobsFor(["apps/api/src/new-file.mjs"]), "pull_request");
  assert.ok(named(readers.checks).includes("readers packages/domain"), named(readers.checks));
  assert.deepEqual(named(forEvent(jobsFor(["biome.json"]), "pull_request").tests), []);
  assert.equal(forEvent(everything, "push"), everything);
});

// fails if: a pull request that changes the contracts merges without the web and API suites that compare their exact
// shapes (#1207), runs them at a budget other than the push's, or a pull request that changes no production contract
// runs them, even when another file of its diff brings them into the plan
test("a pull request that changes the contracts also runs the web and API suites, at the push's budget", () => {
  const limits = (list) => list.map(({ name, budget, timeout }) => [name, budget, timeout]);
  const prFor = (files) =>
    forEvent(
      jobsFor(files),
      "pull_request",
      undefined,
      contractConsumers(files, root, () => undefined),
    ).tests;
  const push = githubJobs(planFor({ event: "push", files: [], root })).tests;
  const pushed = (name) => limits(push.filter((job) => job.name === name))[0];
  assert.deepEqual(limits(prFor(["packages/contracts/src/tools.ts"])), [
    pushed("test apps/api"),
    pushed("test apps/web"),
    ["test packages/contracts", 2, 4],
  ]);
  assert.deepEqual(pushed("test apps/web"), ["test apps/web", 5, 7]);
  assert.deepEqual(named(prFor(["packages/domain/src/schema.ts"])), []);
  assert.deepEqual(named(prFor(["apps/web/src/App.tsx"])), []);
  // A contracts test or README changes nothing the web or the API run, alone or beside a change to the web.
  const contractTest = ["packages/contracts/src/agents.unit.test.ts", "packages/contracts/README.md"];
  assert.deepEqual(named(prFor(contractTest)), ["test packages/contracts"]);
  assert.deepEqual(named(prFor([...contractTest, "apps/web/src/App.tsx"])), ["test packages/contracts"]);
  assert.deepEqual(contractConsumers([], root), []);
});

// fails if: a pull request that changes a package merges without that package's guards, as #1274 and #1277 did: the
// diff planned the package's whole suite, which runs only in the full suite, in the place of its readers (#1280)
test("a pull request that changes a package runs that package's guards, at the pull request's budget", () => {
  const prFor = (files) => matrixFor({ event: "pull_request", files, root, baseVersion: () => undefined });
  const guardsOf = (dir) =>
    READERS.filter(({ test, onlyFiles }) => onlyFiles && test.startsWith(`${dir}/`))
      .map(({ test }) => test.slice(dir.length + 1))
      .sort();
  const packages = [
    ...new Set(READERS.filter(({ onlyFiles }) => onlyFiles).map(({ test }) => test.split("/").slice(0, 2).join("/"))),
  ];
  assert.deepEqual(packages, ["packages/domain", "apps/run-worker"]);
  for (const dir of packages) {
    for (const file of [`${dir}/src/new-file.ts`, `${dir}/src/new-file.unit.test.ts`]) {
      const { checks, tests } = prFor([file]);
      const guard = checks.find(({ name }) => name === `readers ${dir}`);
      assert.ok(guard, `${file}: ${named(checks)}`);
      assert.deepEqual({ budget: guard.budget, timeout: guard.timeout }, { budget: 2, timeout: 4 });
      assert.match(guard.command, /--config \.\.\/\.\.\/tests\/vitest\.files\.config\.ts/);
      for (const test of guardsOf(dir)) assert.ok(guard.command.includes(test), `${test} missing in ${guard.command}`);
      assert.ok(!named(tests).includes(`test ${dir}`), named(tests));
    }
  }
  // Representative files of the diffs of #1274 and #1277, and of #1275, which already ran them.
  const pr1274 = [
    "apps/call-bridge/src/adapters/openai/openai-live-voice.ts",
    "packages/domain/src/modules/calls/end-call.ts",
  ];
  const pr1277 = [
    "packages/domain/src/modules/runs/run-context.ts",
    "packages/domain/src/modules/runs/colleague-tone.ts",
  ];
  const pr1275 = ["apps/call-bridge/src/adapters/openai/openai-live-voice.ts"];
  for (const files of [pr1274, pr1277, pr1275, ["packages/contracts/src/tools.ts"]]) {
    assert.equal(named(prFor(files).checks).filter((name) => name === "readers packages/domain").length, 1, files);
  }
  // The readers with a database stay in the full suite (#1090), and a diff that reaches no package runs no guard.
  const worker = prFor(["apps/run-worker/src/main.ts"]).checks.find(({ name }) => name === "readers apps/run-worker");
  assert.equal(worker.command.includes("telemetry.int.test.ts"), false, worker.command);
  assert.equal(worker.command.includes("replay.wf.test.ts"), false, worker.command);
  assert.ok(!named(prFor(["apps/api/src/new-file.mjs"]).tests).includes("readers apps/run-worker"));
  // A guard the diff reaches without changing its package runs too: Biome's rules, which the workflow guard lints with.
  assert.ok(named(prFor(["biome.json"]).checks).includes("readers apps/run-worker"));
  assert.ok(!named(prFor(["docs/README.md"]).checks).some((name) => name.startsWith("readers ")));
  // A suite that already runs on the pull request takes its guards along.
  assert.deepEqual(packageGuards([{ name: "test packages/domain" }], root, ["test packages/domain"]), []);
  // A push runs the whole suite, guards inside, and no job of its own for them.
  const push = matrixFor({ event: "push", files: [], root });
  assert.deepEqual(push, githubJobs(planFor({ event: "push", files: [], root })));
  assert.ok(!named(push.checks).some((name) => name.startsWith("readers ")));
});

// fails if: a push to development runs only what its diff reaches: the whole suite runs before anything reaches main
test("a push to development plans the whole suite, without journeys or mutation", () => {
  const push = githubJobs(planFor({ event: "push", files: ["docs/README.md"], root }));
  assert.deepEqual(named(push.rust), ["rust"]);
  assert.equal(push.architecture, true);
  assert.deepEqual(
    push.images.map(({ group }) => group),
    IMAGE_GROUPS,
  );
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
    checks: [{ name: "static", command: "bun run lint", budget: 1, timeout: 3 }],
    tests: [],
    images: [],
    rust: [{ name: "rust", budget: 5, timeout: 7 }],
    architecture: false,
  });
  assert.deepEqual(lines, [
    'checks=[{"name":"static","command":"bun run lint","budget":1,"timeout":3}]',
    "tests=[]",
    "images=[]",
    'rust=[{"name":"rust","budget":5,"timeout":7}]',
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
      // #1436: the job of the tests that start the run worker starts Temporal's server too (telemetry.int.test.ts).
      "matrix.name == 'test:scripts' || matrix.name == 'test apps/run-worker' || matrix.name == 'start apps/run-worker' || matrix.name == 'test apps/connectors'",
    ],
    // #1086: each shard runs `bun run test:e2e` on its own specs.
    ["e2e", "bun run test:e2e $specs", undefined],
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

// fails if: a pull request that changes what the run worker checks before it starts merges without the tests that start
// it in production, as #1433 did and turned development red (#1436), runs them at a budget other than the push's, or a
// pull request that changes another file of the worker runs them
test("a pull request that changes the run worker's start checks runs the tests that start it, at the push's budget", () => {
  const prFor = (files) => matrixFor({ event: "pull_request", files, root, baseVersion: () => undefined });
  const start = (files) => prFor(files).tests.filter(({ name }) => name === "start apps/run-worker");
  for (const file of ["apps/run-worker/src/config.ts", "apps/run-worker/src/main.ts"]) {
    assert.deepEqual(start([file]), [
      {
        name: "start apps/run-worker",
        command:
          "bun run --filter @agora/run-worker test src/bundled-subscription-auth.int.test.ts src/telemetry.int.test.ts",
        budget: 5,
        timeout: 7,
      },
    ]);
  }
  assert.deepEqual(start(["apps/run-worker/src/activities/index.ts"]), []);
  assert.deepEqual(start(["apps/run-worker/src/config.unit.test.ts"]), []);
  assert.deepEqual(start(["apps/api/src/config.ts"]), []);
  // The push's full suite already runs both files in `test apps/run-worker`.
  const push = matrixFor({ event: "push", files: [], root });
  assert.deepEqual(
    named(push.tests).filter((name) => name.includes("run-worker")),
    ["test apps/run-worker"],
  );
});
