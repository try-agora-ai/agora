// `bun run ci:local <pr>` (#818): the verification of a pull request, at its exact head commit, on one CI checkout, with
// the result in the commit status `local-ci`, the one merges are checked against (ADR-0087).
import { execFileSync, spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, statfsSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { homedir, loadavg } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { ciPlan, touchesCompose } from "./ci-plan.mjs";
import { parseQuarantine, settleE2eFailure } from "./ci-quarantine.mjs";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));
export const BASE = "development";
const STATUS_CONTEXT = "local-ci";
const STATUS_DESCRIPTION_LIMIT = 140;
const OUTPUT_KEPT_CHARS = 4_000_000;
// docs/DEVELOPMENT.md: "preserve pelo menos 15 GB livres".
const MIN_FREE_BYTES = 15 * 1024 ** 3;
const QUIET_LOAD = 8;
const QUIET_CHECKS = 60;
const QUIET_CHECK_MS = 30_000;

export const stateDir = () => join(process.env.XDG_STATE_HOME ?? join(homedir(), ".local/state"), "agora/ci");

export const sh = (command, args, options = {}) =>
  execFileSync(command, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...options }).trim();

/** The one CI checkout, beside the main one: keeping it keeps node_modules and the caches, and spends no new disk. */
export function ciCheckout() {
  const common = sh("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: repoRoot });
  return join(dirname(dirname(common)), "agora-wt-ci");
}

/**
 * `bun run` loads the caller's .env into this process. Handed down, it would win over the CI checkout's own .env, and
 * the steps would run on the ports and the compose project of the worktree that called them.
 */
export function stepEnv(env, callerDotEnv, checkoutDotEnv) {
  const clean = { ...env };
  for (const key of Object.keys(parseEnv(callerDotEnv))) delete clean[key];
  return { ...clean, ...parseEnv(checkoutDotEnv) };
}

const readIfExists = (path) => (existsSync(path) ? readFileSync(path, "utf8") : "");

function portOpen(port) {
  return new Promise((done) => {
    const socket = connect({ port: Number(port), host: "127.0.0.1", timeout: 2000 });
    const finish = (open) => {
      socket.destroy();
      done(open);
    };
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
    socket.once("timeout", () => finish(false));
  });
}

/** Puts the CI checkout at `sha`, with infrastructure that answers. Returns how to run a step there. */
export async function prepareCheckout({ sha, ownInfra, logPath }) {
  if (statfsSync(homedir()).bavail * statfsSync(homedir()).bsize < MIN_FREE_BYTES) {
    throw new Error("less than 15 GB free: the run would eat what the other authors need (docs/DEVELOPMENT.md)");
  }
  const dir = ciCheckout();
  if (!existsSync(dir)) sh("git", ["worktree", "add", "-q", "--detach", dir, sha], { cwd: repoRoot });
  const callerDotEnv = readIfExists(join(repoRoot, ".env"));
  const env = () => stepEnv(process.env, callerDotEnv, readIfExists(join(dir, ".env")));
  const inCheckout = (command, ...args) => sh(command, args, { cwd: dir, env: env() });
  inCheckout("git", "checkout", "-q", "--detach", sha);
  inCheckout("git", "clean", "-fdq", "-e", ".env", "-e", ".codex");
  inCheckout("node", "scripts/ensure-env.mjs");
  // A run that was killed leaves its infrastructure behind.
  const hasOwnInfra = () => Boolean(parseEnv(readIfExists(join(dir, ".env"))).COMPOSE_PROJECT_NAME);
  if (hasOwnInfra() && !ownInfra) inCheckout("node", "scripts/worktree-env.mjs", "--remove-infra");
  inCheckout("node", "scripts/worktree-env.mjs", ownInfra ? "--own-infra" : "--shared");
  if (ownInfra) {
    inCheckout("bun", "run", "infra:up");
  } else {
    const { POSTGRES_PORT, REDIS_PORT } = parseEnv(readIfExists(join(dir, ".env")));
    for (const port of [POSTGRES_PORT, REDIS_PORT]) {
      if (!(await portOpen(port))) {
        throw new Error(
          `the shared infrastructure is down (port ${port}): run \`bun run infra:up\` in the main checkout`,
        );
      }
    }
  }
  mkdirSync(dirname(logPath), { recursive: true });
  const log = createWriteStream(logPath);
  return {
    dir,
    exec: (step) => runStep(step, dir, env(), log),
    close: async () => {
      if (ownInfra) inCheckout("node", "scripts/worktree-env.mjs", "--remove-infra");
      // 12 GB after one build, and only a Rust diff or the night asks for it: compiling again is cheaper than the disk.
      rmSync(join(dir, "rust/target"), { recursive: true, force: true });
      await new Promise((done) => log.end(done));
    },
  };
}

function runStep(step, cwd, env, log) {
  return new Promise((done) => {
    log.write(`\n== ${step.name}\n`);
    const child = spawn(step.command[0], step.command.slice(1), { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    const keep = (chunk) => {
      log.write(chunk);
      output = (output + chunk).slice(-OUTPUT_KEPT_CHARS);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    child.on("error", (error) => keep(`${error.message}\n`));
    child.on("close", (code) => done({ code: code ?? 1, output }));
  });
}

/** The machine is shared with the authors: a step that only timed out waits for quiet before it counts. */
export async function waitForQuiet(load = () => loadavg()[0], pause = QUIET_CHECK_MS) {
  for (let check = 0; check < QUIET_CHECKS && load() >= QUIET_LOAD; check += 1) {
    await new Promise((done) => setTimeout(done, pause));
  }
}

const onlyTransient = ({ transient }, output) =>
  Boolean(transient) && transient.again.test(output) && !transient.real.test(output);

/**
 * Stops at the first red step: it already blocks the merge, and the later steps are the heaviest. The nightly run asks
 * to go on, since nothing waits for it and the issue should list everything that broke.
 *
 * @param {Array<{ name: string, command: string[], transient?: { again: RegExp, real: RegExp } }>} steps
 * @param {object} deps
 * @param {(step: object) => Promise<{ code: number, output: string }>} deps.exec
 * @param {() => Promise<void>} deps.quiet
 * @param {(step: object, output: string) => Promise<{ passed: boolean, notes: string[] }>} deps.settleE2e
 * @param {boolean} [deps.keepGoing]
 */
export async function runPipeline(steps, { exec, quiet, settleE2e, keepGoing = false }) {
  const lines = [];
  const failed = [];
  const tails = [];
  for (const step of steps) {
    if (failed.length > 0 && !keepGoing) {
      lines.push(`skip ${step.name}`);
      continue;
    }
    const started = performance.now();
    let { code, output } = await exec(step);
    if (code !== 0 && onlyTransient(step, output)) {
      lines.push(`note ${step.name} timed out under load; ran it once more`);
      await quiet();
      ({ code, output } = await exec(step));
    }
    if (code !== 0 && step.name === "e2e") {
      const { passed, notes } = await settleE2e(step, output);
      lines.push(...notes);
      if (passed) code = 0;
    }
    lines.push(`${code === 0 ? "ok  " : "FAIL"} ${step.name} (${Math.round((performance.now() - started) / 1000)}s)`);
    if (code !== 0) {
      failed.push(step.name);
      tails.push(output);
    }
  }
  return { failed, lines, tail: tails.join("\n") };
}

/** Opens one issue per title, or adds to the one already open. */
export function openOrUpdateIssue(title, body, run = sh) {
  const open = JSON.parse(
    run("gh", ["issue", "list", "--state", "open", "--search", `"${title}" in:title`, "--json", "number,title"]),
  );
  const issue = open.find((each) => each.title === title);
  if (issue) {
    run("gh", ["issue", "comment", String(issue.number), "--body", body]);
    return issue.number;
  }
  return run("gh", [
    "issue",
    "create",
    "--title",
    title,
    "--body",
    body,
    "--label",
    "type: issue",
    "--label",
    "area: fundação",
  ]);
}

export function e2eSettler({ checkout, label, report = openOrUpdateIssue }) {
  return (_step, output) =>
    settleE2eFailure({
      output,
      label,
      quarantine: parseQuarantine(readIfExists(join(checkout.dir, "e2e/quarantine.txt"))),
      ledger: join(stateDir(), "flaky-ledger.txt"),
      quiet: waitForQuiet,
      rerun: () =>
        checkout.exec({
          name: "e2e (retry of the failed journeys)",
          command: [
            "bash",
            "-c",
            "bun run check:node >/dev/null && bunx playwright test -c e2e/playwright.config.ts --last-failed",
          ],
        }),
      unstable: (key, runs) =>
        report(
          `Teste e2e instável: ${key}`,
          `\`${key}\` passou só na nova tentativa em ${runs} execuções (a última em ${label}). Diagnostique com comandos e traces. Para deixar de receber este aviso enquanto isso, acrescente a linha em \`e2e/quarantine.txt\` por pull request, citando esta issue (\`docs/DEVELOPMENT.md\`).`,
        ),
    });
}

function realGithub(pr) {
  return {
    read: () =>
      JSON.parse(
        sh("gh", ["pr", "view", String(pr), "--json", "headRefName,headRefOid,baseRefName,body"], { cwd: repoRoot }),
      ),
    status: (sha, state, description) =>
      sh(
        "gh",
        [
          "api",
          `repos/{owner}/{repo}/statuses/${sha}`,
          "-f",
          `state=${state}`,
          "-f",
          `context=${STATUS_CONTEXT}`,
          "-f",
          `description=${description.slice(0, STATUS_DESCRIPTION_LIMIT)}`,
        ],
        { cwd: repoRoot },
      ),
  };
}

const gitInRepo = (...args) => sh("git", args, { cwd: repoRoot });

function realRepository() {
  return {
    fetch: (headRef) => gitInRepo("fetch", "-q", "origin", headRef, BASE),
    isUpToDate: (sha) => {
      try {
        gitInRepo("merge-base", "--is-ancestor", `origin/${BASE}`, sha);
        return true;
      } catch {
        return false;
      }
    },
    changedFiles: (sha) =>
      gitInRepo("diff", "--name-only", "--no-renames", `origin/${BASE}...${sha}`).split("\n").filter(Boolean),
  };
}

/**
 * Runs the pull request's verification and says so on its commit. A run that could not judge the code (no disk, no
 * infrastructure, a crash) ends as `error`, not `failure`: both block the merge, but only one blames the diff.
 *
 * @returns {Promise<{ ok: boolean, sha: string, lines: string[] }>}
 */
export async function runPr(pr, deps = {}) {
  const github = deps.github ?? realGithub(pr);
  const repository = deps.repository ?? realRepository();
  const prepare = deps.prepare ?? prepareCheckout;
  const plan = deps.plan ?? ciPlan;
  const settler = deps.settler ?? e2eSettler;
  const { headRefName, headRefOid: sha, baseRefName, body } = github.read();
  // A promotion is judged by the founder, and a head other than a work branch does not fit the checks below.
  if (baseRefName !== BASE)
    throw new Error(`ci:local checks pull requests into ${BASE}; #${pr} goes to ${baseRefName}`);
  repository.fetch(headRefName);
  if (!repository.isUpToDate(sha)) {
    const reason = `behind ${BASE}: merge it first (\`bun run publish:pr\` does)`;
    github.status(sha, "failure", reason);
    return { ok: false, sha, lines: [`FAIL ${reason}`] };
  }
  github.status(sha, "pending", "running locally");
  const files = repository.changedFiles(sha);
  let checkout;
  const bodyFile = join(stateDir(), `pr${pr}-body.md`);
  try {
    mkdirSync(stateDir(), { recursive: true });
    writeFileSync(bodyFile, body);
    checkout = await prepare({ sha, ownInfra: touchesCompose(files), logPath: join(stateDir(), `pr${pr}.log`) });
    const steps = [
      // The pull request's tree, not the caller's: only it knows which specs and workspaces exist at this commit.
      ...plan(files, checkout.dir),
      { name: "pr-format", command: ["bun", "run", "check:pr", bodyFile, "--base", `origin/${BASE}`] },
    ];
    const { failed, lines } = await runPipeline(steps, {
      exec: checkout.exec,
      quiet: waitForQuiet,
      settleE2e: settler({ checkout, label: `pr${pr}` }),
    });
    const ok = failed.length === 0;
    github.status(
      sha,
      ok ? "success" : "failure",
      ok ? `${steps.length} steps passed locally` : `failed: ${failed.join(", ")}`,
    );
    return { ok, sha, lines };
  } catch (error) {
    github.status(sha, "error", `could not run: ${error.message}`);
    throw error;
  } finally {
    rmSync(bodyFile, { force: true });
    await checkout?.close();
  }
}

/** A killed run must not leave `pending` on the commit, where it reads as still running. */
function reportDeath(pr, github = realGithub(pr)) {
  const sha = github.read().headRefOid;
  github.status(sha, "error", "the run was killed");
}

export function requireLock(env = process.env) {
  if (!env.AGORA_CI_LOCKED) throw new Error("run this through its `bun run` script, which takes the CI lock");
}

if (import.meta.main) {
  const pr = process.argv[2];
  if (!/^\d+$/.test(pr ?? "")) {
    console.error("Usage: bun run ci:local <pull-request-number>");
    process.exit(2);
  }
  requireLock();
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      reportDeath(pr);
      process.exit(1);
    });
  }
  const { ok, sha, lines } = await runPr(pr);
  console.log(
    `${lines.join("\n")}\n${ok ? "LOCAL_CI_OK" : "LOCAL_CI_FAIL"} pr${pr} ${sha}\nlog: ${resolve(stateDir(), `pr${pr}.log`)}`,
  );
  process.exitCode = ok ? 0 : 1;
}
