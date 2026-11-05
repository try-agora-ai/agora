// Operates the Rust services of the staging environment (ADR-0097). A merge in rust/ reaches them through the provider's
// GitHub trigger, like every other service; this script is for what that trigger does not do:
//
//   node scripts/staging-rust.mjs deploy <core|credentials> [commit]   upload one commit and wait for the final state
//   node scripts/staging-rust.mjs drift                                compare what runs with development's rust/
//
// Exit codes: 0 done and confirmed, 1 failed or diverged, 2 refused before touching anything.
// Staging only, by construction: the environment is a literal here and no argument changes it (ADR-0087).
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ENVIRONMENT = "staging";
const PROJECT = "c88b29e3-398d-45f5-9671-3eea158370de";
const SERVICES = ["core", "credentials"];
const DEVELOPMENT = "origin/development";
const FAILED = new Set(["FAILED", "CRASHED", "REMOVED", "REMOVING", "SKIPPED"]);
const RUNNING = new Set(["SUCCESS", "SLEEPING"]);
/** Newer than the running deployment and worth saying so. SKIPPED is normal: a merge outside rust/ is skipped. */
const ATTEMPT_FAILED = new Set(["FAILED", "CRASHED"]);

const envMs = (name, fallback) => Number(process.env[name] ?? fallback);

/**
 * Follows one deployment, found by the message of this run, until it ends. Never true on anything but a final state
 * that held for `settleMs`; a state it does not know keeps waiting, so a new one ends in the timeout and not in green.
 */
export async function waitForDeployment({
  message,
  list,
  pollMs,
  settleMs,
  timeoutMs,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = Date.now,
}) {
  const start = now();
  let upSince = null;
  let last = "not created";
  for (;;) {
    const found = (await list()).find((deployment) => deployment.meta?.cliMessage === message);
    if (found) last = found.status;
    if (FAILED.has(found?.status)) {
      const why = found.meta?.skippedReason ? `: ${found.meta.skippedReason}` : "";
      return { ok: false, reason: `deployment ended ${found.status}${why}` };
    }
    if (RUNNING.has(found?.status)) {
      upSince ??= now();
      if (now() - upSince >= settleMs) return { ok: true, status: found.status };
    } else {
      upSince = null;
    }
    if (now() - start >= timeoutMs) {
      return { ok: false, reason: `no final state after ${timeoutMs} ms (last seen: ${last})` };
    }
    await sleep(pollMs);
  }
}

/** A GitHub deployment carries its commit; an upload carries it in the message written by `deploy`. */
function commitOf(deployment) {
  return deployment.meta?.commitHash ?? deployment.meta?.cliMessage?.match(/^rust\/ at (\S+)/)?.[1];
}

/**
 * Compares trees and not commits: a merge outside rust/ moves development without changing what these services run.
 * @param {{ expectedTree: string, deployments: Record<string, object[]>, treeOf: (commit: string) => string | undefined }} input
 * @returns {string[]} one line per problem; the deployments come newest first
 */
export function findDrift({ expectedTree, deployments, treeOf }) {
  const problems = [];
  for (const [service, list] of Object.entries(deployments)) {
    const runningAt = list.findIndex((deployment) => RUNNING.has(deployment.status));
    const failed = list.slice(0, runningAt === -1 ? list.length : runningAt).find((d) => ATTEMPT_FAILED.has(d.status));
    if (failed) problems.push(`${service}: the newest attempt ended ${failed.status}`);
    if (runningAt === -1) {
      if (!failed) problems.push(`${service}: nothing is running (is staging stopped?)`);
      continue;
    }
    const commit = commitOf(list[runningAt]);
    const tree = commit && treeOf(commit);
    if (!tree) problems.push(`${service}: cannot tell which commit is running (${commit ?? "none recorded"})`);
    else if (tree !== expectedTree) problems.push(`${service}: running rust/ from ${commit}, not development's`);
  }
  return problems;
}

function git(...args) {
  return spawnSync("git", args, { encoding: "utf8" });
}

function resolveCommit(commit) {
  const resolved = git("rev-parse", "--verify", "--quiet", `${commit}^{commit}`);
  return resolved.status === 0 ? resolved.stdout.trim() : null;
}

function fetchDevelopment() {
  const fetched = git("fetch", "--quiet", "origin");
  if (fetched.status !== 0) throw new Error(`git fetch failed: ${fetched.stderr.trim()}`);
}

function railway(...args) {
  return spawnSync("railway", args, { encoding: "utf8" });
}

function listDeployments(service, limit) {
  const listed = railway(
    "deployment",
    "list",
    "--service",
    service,
    "--environment",
    ENVIRONMENT,
    "--project",
    PROJECT,
    "--limit",
    String(limit),
    "--json",
  );
  if (listed.status !== 0) throw new Error(`could not list ${service}: ${listed.stderr.trim()}`);
  return JSON.parse(listed.stdout);
}

/**
 * The upload keeps the rust/ prefix, the same shape as the repository: the watch pattern `rust/**` matches it, and the
 * service's root directory `rust` makes that folder the build context, as in a GitHub build (ADR-0097).
 */
function upload(service, commit, message) {
  const dir = mkdtempSync(join(tmpdir(), "staging-rust-"));
  try {
    const exported = spawnSync("sh", ["-c", 'git archive "$1" rust | tar -x -C "$2"', "sh", commit, dir], {
      encoding: "utf8",
    });
    if (exported.status !== 0) return { ok: false, reason: `could not export rust/: ${exported.stderr.trim()}` };
    const sent = railway(
      "up",
      dir,
      "--path-as-root",
      "--service",
      service,
      "--environment",
      ENVIRONMENT,
      "--project",
      PROJECT,
      "--detach",
      "-m",
      message,
    );
    return sent.status === 0
      ? { ok: true }
      : { ok: false, reason: `upload failed with exit code ${sent.status}: ${sent.stderr.trim()}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function deploy(service, requested) {
  if (!SERVICES.includes(service)) return usage();
  if (requested === undefined) fetchDevelopment();
  const commit = resolveCommit(requested ?? DEVELOPMENT);
  if (!commit) return usage();
  const message = `rust/ at ${commit} run ${Date.now()}`;
  const sent = upload(service, commit, message);
  if (!sent.ok) return fail(`${service}: ${sent.reason}`);
  console.log(`${service}: uploaded ${commit}, waiting for the final state`);
  const result = await waitForDeployment({
    message,
    list: () => listDeployments(service, 20),
    pollMs: envMs("STAGING_RUST_POLL_MS", 10_000),
    settleMs: envMs("STAGING_RUST_SETTLE_MS", 60_000),
    timeoutMs: envMs("STAGING_RUST_TIMEOUT_MS", 45 * 60_000),
  });
  if (!result.ok) return fail(`${service}: ${result.reason}`);
  console.log(`${service}: ${result.status} at ${commit}`);
  return 0;
}

function treeOf(commit) {
  const tree = git("rev-parse", "--verify", "--quiet", `${commit}:rust`);
  return tree.status === 0 ? tree.stdout.trim() : undefined;
}

function drift() {
  fetchDevelopment();
  const deployments = Object.fromEntries(SERVICES.map((service) => [service, listDeployments(service, 50)]));
  const problems = findDrift({ expectedTree: treeOf(DEVELOPMENT), deployments, treeOf });
  if (problems.length > 0) return fail(problems.join("\n"));
  console.log(`core and credentials run ${DEVELOPMENT}'s rust/`);
  return 0;
}

function fail(message) {
  console.error(message);
  return 1;
}

function usage() {
  console.error(`Usage: staging-rust.mjs deploy <${SERVICES.join("|")}> [commit]\n       staging-rust.mjs drift`);
  return 2;
}

async function main([command, ...args]) {
  if (command === "deploy") return deploy(...args);
  if (command === "drift" && args.length === 0) return drift();
  return usage();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(error.message);
      process.exitCode = 1;
    },
  );
}
