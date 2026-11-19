// `node scripts/ci-matrix.mjs` (#1084): the jobs of `ci.yml`, from the same plan as `bun run ci:local` (ci-plan.mjs).
// Each step of the plan becomes a job of its own, with its own time budget, so a pull request waits for its slowest job
// instead of the sum of them. A pull request runs what its diff reaches; a push to development runs the whole suite,
// so everything that reaches main went through it. Journeys (ADR-0092) and the mutation (ADR-0114) stay out.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ciPlan, fullPlan } from "./ci-plan.mjs";

/** The groups of `scripts/smoke-images.sh`: each builds only the images its checks start. */
export const IMAGE_GROUPS = ["api-web", "run-worker", "core-connectors", "credentials"];

/** Minutes. A job past its budget fails instead of holding the pull request until the job's default limit. */
const BUDGETS = { audit: 2, static: 5, typecheck: 5, "test:scripts": 5, build: 10, readers: 5, test: 15 };

const SAFE = /^[\w@%+=:,./-]+$/;
export const shellJoin = (args) =>
  args.map((arg) => (SAFE.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`)).join(" ");

/**
 * @param {Array<{ name: string, command: string[], phase?: string }>} steps a plan of ci-plan.mjs
 * @returns {{ checks: object[], tests: object[], images: string[], rust: boolean, architecture: boolean }}
 *   `checks` need no database; `tests` run beside Postgres, Valkey and S3. The script tests are among them: some start
 *   the test setup against Postgres (scripts/test-global-setup.test.mjs).
 */
export function githubJobs(steps) {
  const jobs = { checks: [], tests: [], images: [], rust: false, architecture: false };
  for (const step of steps) {
    const command = shellJoin(step.command);
    const kind = step.name.split(" ")[0];
    // Each job installs, and the jobs that start Temporal's server prepare its binary (ci.yml).
    if (["install", "temporal", "e2e", "mutation"].includes(step.name)) continue;
    if (step.name === "rust") jobs.rust = true;
    else if (step.name === "architecture") jobs.architecture = true;
    else if (step.name === "images") jobs.images = IMAGE_GROUPS;
    else if (step.name === "test:latency-startup") {
      // #1136: after the script tests in their job, alone on its runner, with the database they share.
      const scripts = jobs.tests.find(({ name }) => name === "test:scripts");
      scripts.command = `${scripts.command} && ${command}`;
    } else if (step.name === "check:bundle") {
      // It measures the build's output, so it runs in the build's job.
      const build = jobs.checks.find(({ name }) => name === "build");
      build.command = `${build.command} && ${command}`;
    } else if (step.phase === "tests" || step.name === "test:scripts")
      jobs.tests.push({ name: step.name, command, budget: BUDGETS[kind] });
    else jobs.checks.push({ name: step.name, command, budget: BUDGETS[kind] });
  }
  return jobs;
}

/** @param {{ event: string, files: string[], root: string }} run */
export function planFor({ event, files, root }) {
  return event === "pull_request" ? ciPlan(files, root) : fullPlan(root);
}

/** `$GITHUB_OUTPUT` takes one `name=value` per line. */
export function outputLines({ checks, tests, images, rust, architecture }) {
  return [
    `checks=${JSON.stringify(checks)}`,
    `tests=${JSON.stringify(tests)}`,
    `images=${JSON.stringify(images)}`,
    `rust=${rust}`,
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
  const lines = outputLines(githubJobs(planFor({ event, files, root })));
  console.log(lines.join("\n"));
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join("\n")}\n`);
}
