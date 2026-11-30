// `node scripts/ci-matrix.mjs` (#1084): the jobs of `ci.yml`, from the same plan as `bun run ci:local` (ci-plan.mjs).
// Each step of the plan becomes a job of its own, with its own time budget, so a pull request waits for its slowest job
// instead of the sum of them. A pull request runs what its diff reaches; a push to development runs the whole suite,
// so everything that reaches main went through it. Journeys have their own sharded job in ci.yml (ADR-0092), and the
// mutation its own daily workflow (ADR-0114).
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ciPlan, fullPlan, guardSteps } from "./ci-plan.mjs";

/** The groups of `scripts/smoke-images.sh`: each builds only the images its checks start. */
export const IMAGE_GROUPS = [
  "api-web",
  "run-worker",
  "core-connectors",
  "credentials",
  "call-bridge",
  "meeting-gateway",
];

/**
 * #1090, the founder's decision of 2026-11-18: a pull request runs only the jobs that fit their budget, measured on
 * Actions. Every other job runs in the full suite of a push to development, at its full-suite budget (ADR-0130, #1090 amendment). A job that gets
 * faster (#1088) comes back to the pull request, at the pull request's budget, by joining this list: a test job by its
 * name, Rust as "rust", one group of images as "images <group>".
 */
const PULL_REQUEST_JOBS = new Set([
  "audit",
  "static",
  "typecheck",
  "build",
  "readers packages/domain",
  "test packages/contracts",
  "test packages/telemetry",
  "architecture",
]);

/**
 * #1211: the web and API suites compare the exact shapes of the contracts, and a change to them reached development
 * untested and turned it red (#1207). A pull request whose diff touches the contracts runs those two suites too, at the
 * budget of the push's full suite (ADR-0130, #1211 amendment). Only when the contract files alone reach them: a test or
 * a README of the package does not, even beside a change elsewhere that brings the web's suite into the plan.
 */
const CONTRACTS = /^packages\/contracts\//;
const CONTRACT_CONSUMERS = ["test apps/web", "test apps/api"];

/**
 * The consumers' jobs the diff's contract files reach by themselves, in the plan of ci-plan.mjs.
 *
 * @param {string[]} files what the diff changed
 * @param {string} root the tree of the commit being checked
 * @param {(path: string) => string | undefined} [baseVersion] a file's content on the base branch
 */
export function contractConsumers(files, root, baseVersion) {
  const contracts = files.filter((file) => CONTRACTS.test(file));
  // ciPlan reads an empty list as a wrong one and plans everything.
  if (contracts.length === 0) return [];
  const reached = new Set(ciPlan(contracts, root, baseVersion).map(({ name }) => name));
  return CONTRACT_CONSUMERS.filter((name) => reached.has(name));
}

/**
 * #1436: what the run worker checks before it starts (config.ts, main.ts) refused it without SIGN_UP in production, and
 * only the full suite of the push started it as its image does: development turned red and staging lost its worker. A
 * pull request whose diff touches those files runs the tests that start the worker in production, at the push's budget
 * (ADR-0130, #1436 amendment).
 */
const WORKER_START = /^apps\/run-worker\/src\/(config|main)\.ts$/;
export const WORKER_START_TESTS = {
  name: "start apps/run-worker",
  command: [
    "bun",
    "run",
    "--filter",
    "@agora/run-worker",
    "test",
    "src/bundled-subscription-auth.int.test.ts",
    "src/telemetry.int.test.ts",
  ],
  phase: "tests",
};

/**
 * The job of the tests that start the run worker in production, when the diff touches what it checks at start.
 *
 * @param {string[]} files what the diff changed
 */
export function workerStartSteps(files) {
  return files.some((file) => WORKER_START.test(file)) ? [WORKER_START_TESTS] : [];
}

/**
 * #1280: a diff that changes a package plans its whole suite, which takes the place of the package's readers in the
 * plan; when that suite is not among the jobs a pull request runs, the pull request runs the package's guards instead,
 * the readers that use no database, at the pull request's budget (ADR-0130, #1280 amendment). Without them a change to
 * packages/domain merged past its own guard, and only the next pull request, which did not touch it, failed (#1274).
 *
 * @param {Array<{ name: string }>} steps a plan of ci-plan.mjs
 * @param {string} root the tree of the commit being checked
 * @param {Set<string> | string[]} running the jobs that already run on the pull request, the consumers included
 */
export function packageGuards(steps, root, running = PULL_REQUEST_JOBS) {
  const runs = new Set(running);
  const dropped = steps
    .map(({ name }) => name.match(/^test (.+)$/)?.[1])
    .filter((dir) => dir && !runs.has(`test ${dir}`));
  return guardSteps(dropped, root);
}

/**
 * Minutes (ADR-0015, #1090). The job's last step fails it past its budget (scripts/ci-budget.mjs); `timeout-minutes`,
 * two minutes later, only stops a job that hangs, and leaves the budget step the time to name the slow steps.
 * Audit and build are not in #1090's list: the audit is a static check, and the build is held to a test shard's budget.
 * A job that runs only in the full suite gets the measured limit plus margin instead (FULL_SUITE_BUDGETS).
 */
const BUDGETS = {
  audit: 1,
  static: 1,
  typecheck: 1,
  "test:scripts": 2,
  build: 2,
  readers: 2,
  test: 2,
  rust: 3,
  images: 4,
};
const FULL_SUITE_BUDGETS = { "test:scripts": 5, readers: 5, test: 5, start: 5, rust: 5 };
/**
 * #1243: the meeting gateway's image installs Google Chrome from Google's repository, which the other images do not;
 * not measured on Actions yet, so it gets twice the images' budget until it is.
 */
const NAMED_BUDGETS = { "images meeting-gateway": 8 };
const limits = (name, kind, pullRequestJobs) => {
  const budget =
    NAMED_BUDGETS[name] ?? (pullRequestJobs.has(name) ? BUDGETS[kind] : (FULL_SUITE_BUDGETS[kind] ?? BUDGETS[kind]));
  return { budget, timeout: budget + 2 };
};

/**
 * On a pull request, only the jobs of the pull request's list, plus the `consumers` the contracts reach
 * (contractConsumers, #1211); on a push, every job of the plan. The consumers keep the budget githubJobs gave them: they are not
 * on the list, so it is the full suite's.
 */
export function forEvent(jobs, event, pullRequestJobs = PULL_REQUEST_JOBS, consumers = []) {
  if (event !== "pull_request") return jobs;
  const listed = ({ name }) => pullRequestJobs.has(name) || consumers.includes(name);
  return {
    checks: jobs.checks.filter(listed),
    tests: jobs.tests.filter(listed),
    images: jobs.images.filter(listed),
    rust: jobs.rust.filter(listed),
    architecture: jobs.architecture && pullRequestJobs.has("architecture"),
  };
}

const SAFE = /^[\w@%+=:,./-]+$/;
export const shellJoin = (args) =>
  args.map((arg) => (SAFE.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`)).join(" ");

/**
 * @param {Array<{ name: string, command: string[], phase?: string }>} steps a plan of ci-plan.mjs
 * @param {Set<string>} pullRequestJobs the jobs that run on a pull request, at the pull request's budget
 * @returns {{ checks: object[], tests: object[], images: object[], rust: object[], architecture: boolean }}
 *   `rust` and `images` are matrices too, so each carries its budget: one entry for Rust, one per group of images.
 *   `checks` need no database; `tests` run beside Postgres, Valkey and S3. The script tests are among them: some start
 *   the test setup against Postgres (scripts/test-global-setup.test.mjs).
 */
export function githubJobs(steps, pullRequestJobs = PULL_REQUEST_JOBS) {
  const job = (name, command, kind) => ({ name, command, ...limits(name, kind, pullRequestJobs) });
  const jobs = { checks: [], tests: [], images: [], rust: [], architecture: false };
  for (const step of steps) {
    const command = shellJoin(step.command);
    const kind = step.name.split(" ")[0];
    // Each job installs, and the jobs that start Temporal's server prepare its binary (ci.yml).
    if (["install", "temporal", "e2e", "mutation"].includes(step.name)) continue;
    if (step.name === "rust") jobs.rust = [{ name: "rust", ...limits("rust", "rust", pullRequestJobs) }];
    else if (step.name === "architecture") jobs.architecture = true;
    else if (step.name === "images")
      jobs.images = IMAGE_GROUPS.map((group) => ({
        name: `images ${group}`,
        group,
        ...limits(`images ${group}`, "images", pullRequestJobs),
      }));
    else if (step.name === "test:latency-startup") {
      // #1136: after the script tests in their job, alone on its runner, with the database they share.
      const scripts = jobs.tests.find(({ name }) => name === "test:scripts");
      scripts.command = `${scripts.command} && ${command}`;
    } else if (step.name === "check:bundle") {
      // It measures the build's output, so it runs in the build's job.
      const build = jobs.checks.find(({ name }) => name === "build");
      build.command = `${build.command} && ${command}`;
    } else if (step.phase === "tests" || step.name === "test:scripts") jobs.tests.push(job(step.name, command, kind));
    else jobs.checks.push(job(step.name, command, kind));
  }
  return jobs;
}

/** @param {{ event: string, files: string[], root: string }} run */
export function planFor({ event, files, root }) {
  return event === "pull_request" ? ciPlan(files, root) : fullPlan(root);
}

/**
 * The jobs of `ci.yml` for an event: the plan, the contracts' consumers (#1211) and the package guards (#1280).
 *
 * @param {{ event: string, files: string[], root: string, baseVersion?: (path: string) => string | undefined }} run
 */
export function matrixFor({ event, files, root, baseVersion }) {
  if (event !== "pull_request") return forEvent(githubJobs(fullPlan(root)), event);
  const consumers = [
    ...contractConsumers(files, root, baseVersion),
    ...workerStartSteps(files).map(({ name }) => name),
  ];
  const plan = [...ciPlan(files, root, baseVersion), ...workerStartSteps(files)];
  const guards = packageGuards(plan, root, [...PULL_REQUEST_JOBS, ...consumers]);
  // Every job of guards with no database fits the pull request's budget, whichever diff brought it.
  const light = [...plan, ...guards].filter(({ name, phase }) => name.startsWith("readers ") && phase === "checks");
  const pullRequestJobs = new Set([...PULL_REQUEST_JOBS, ...light.map(({ name }) => name)]);
  return forEvent(githubJobs([...plan, ...guards], pullRequestJobs), event, pullRequestJobs, consumers);
}

/** `$GITHUB_OUTPUT` takes one `name=value` per line. */
export function outputLines({ checks, tests, images, rust, architecture }) {
  return [
    `checks=${JSON.stringify(checks)}`,
    `tests=${JSON.stringify(tests)}`,
    `images=${JSON.stringify(images)}`,
    `rust=${JSON.stringify(rust)}`,
    `architecture=${architecture}`,
  ];
}

if (import.meta.main) {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const event = process.env.GITHUB_EVENT_NAME ?? "pull_request";
  const base = process.env.GITHUB_BASE_REF || "development";
  const files =
    event === "pull_request"
      ? execFileSync("git", ["diff", "--name-only", "--no-renames", `origin/${base}...HEAD`], {
          cwd: root,
          encoding: "utf8",
        })
          .split("\n")
          .filter(Boolean)
      : [];
  const lines = outputLines(matrixFor({ event, files, root }));
  console.log(lines.join("\n"));
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join("\n")}\n`);
}
