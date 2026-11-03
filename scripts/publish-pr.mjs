// `bun run publish:pr <branch> <description-file>` (#818): the one way to publish. Brings `development` in, runs the
// local CI on the result, opens the pull request and merges it with `local-ci` green on that exact commit (ADR-0087).
// Nothing is cleaned until GitHub says merged=true: any stop before it leaves the worktree and the branch as they were.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseEnv } from "node:util";
import { BASE, NIGHTLY_ISSUE, requireLock, runPr } from "./ci-local.mjs";

const OWN_INFRA_PREFIX = "agora-wt-";

function realRun(command, args, options = {}) {
  const { status, stdout, stderr } = spawnSync(command, args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
  return { code: status ?? 1, out: (stdout ?? "").trim(), err: (stderr ?? "").trim() };
}

export function worktreeOf(branch, porcelain) {
  for (const block of porcelain.split("\n\n")) {
    if (block.split("\n").includes(`branch refs/heads/${branch}`)) return block.match(/^worktree (.+)$/m)?.[1];
  }
  return undefined;
}

/** After the merge. Each failure is reported and the next step still runs; `git worktree remove` refuses dirty trees. */
function cleanUp({ branch, worktree, run, log }) {
  const problems = [];
  const attempt = (what, command, args, options) => {
    const { code, err } = run(command, args, options);
    if (code !== 0) problems.push(`${what}: ${err}`);
  };
  attempt("delete the remote branch", "git", ["-C", worktree, "push", "origin", "--delete", branch]);
  const dotEnv = join(worktree, ".env");
  const project = existsSync(dotEnv) ? parseEnv(readFileSync(dotEnv, "utf8")).COMPOSE_PROJECT_NAME : undefined;
  if (project?.startsWith(OWN_INFRA_PREFIX)) {
    attempt("remove its infrastructure", "bun", ["run", "worktree:remove-infra"], { cwd: worktree });
  }
  const codex = join(worktree, ".codex");
  if (existsSync(codex)) {
    // docs/DEVELOPMENT.md: .codex/ holds local configuration that the worktree's removal would lose.
    cpSync(codex, join(homedir(), ".config/agora", `codex-backup-${basename(worktree)}`), { recursive: true });
  }
  const main = run("git", ["-C", worktree, "rev-parse", "--path-format=absolute", "--git-common-dir"]).out;
  attempt("remove the worktree", "git", ["--git-dir", main, "worktree", "remove", worktree]);
  attempt("delete the local branch", "git", ["--git-dir", main, "branch", "-D", branch]);
  for (const problem of problems) log(`CLEANUP_INCOMPLETE ${problem}`);
}

/**
 * @param {{ branch: string, bodyFile: string }} target
 * @param {{ run?: typeof realRun, ci?: (pr: string) => Promise<{ ok: boolean, sha: string, lines: string[] }>, log?: (line: string) => void }} [deps]
 * @returns {Promise<number>} the exit code
 */
export async function publish({ branch, bodyFile }, { run = realRun, ci = runPr, log = console.log } = {}) {
  const stop = (reason) => {
    log(`PUBLISH_STOPPED ${reason}\nNothing was cleaned.`);
    return 1;
  };
  // It warns and goes on: the pull request may be the fix, and a red of its own still stops below.
  const redIssues = run("gh", [
    "issue",
    "list",
    "--state",
    "open",
    "--search",
    `"${NIGHTLY_ISSUE}" in:title`,
    "--json",
    "number,title",
  ]);
  const redBase = JSON.parse(redIssues.out || "[]").find(({ title }) => title === NIGHTLY_ISSUE);
  const baseWarning = redBase
    ? `BASE_RED ${BASE} failed its last nightly run (#${redBase.number}): a red here may not be yours.`
    : "";
  if (baseWarning) log(baseWarning);
  const worktree = worktreeOf(branch, run("git", ["worktree", "list", "--porcelain"]).out);
  if (!worktree) return stop(`no worktree has ${branch} checked out`);
  const git = (...args) => run("git", ["-C", worktree, ...args]);
  const gh = (...args) => run("gh", args, { cwd: worktree });
  if (git("status", "--porcelain").out) return stop(`${worktree} has uncommitted changes`);
  const fetched = git("fetch", "-q", "origin", BASE);
  if (fetched.code !== 0) return stop(`could not fetch ${BASE}: ${fetched.err}`);

  if (git("merge", "--no-edit", `origin/${BASE}`).code !== 0) {
    git("merge", "--abort");
    return stop(`${branch} conflicts with ${BASE}: merge it by hand in ${worktree} and publish again`);
  }
  const format = run("node", ["scripts/check-pr.mjs", bodyFile], { cwd: worktree });
  if (format.code !== 0) return stop(`the description or the branch fails check:pr:\n${format.out}\n${format.err}`);
  const pushed = git("push", "-u", "origin", branch);
  if (pushed.code !== 0) return stop(`the push was refused: ${pushed.err}`);

  const open = JSON.parse(gh("pr", "list", "--head", branch, "--state", "open", "--json", "number").out || "[]");
  let pr = open[0]?.number;
  if (pr) {
    const edited = gh("pr", "edit", String(pr), "--body-file", bodyFile);
    if (edited.code !== 0) return stop(`could not update #${pr}: ${edited.err}`);
  } else {
    const title = git("log", "--no-merges", "--reverse", "--format=%s", `origin/${BASE}..HEAD`).out.split("\n")[0];
    const created = gh("pr", "create", "--base", BASE, "--head", branch, "--title", title, "--body-file", bodyFile);
    if (created.code !== 0) return stop(`could not open the pull request: ${created.err}`);
    pr = created.out.match(/\/pull\/(\d+)/)?.[1];
    if (!pr) return stop(`gh did not say which pull request it opened: ${created.out}`);
  }

  const { ok, sha, lines } = await ci(String(pr));
  log(lines.join("\n"));
  if (!ok) return stop(`local CI is red on #${pr}, which stays open. ${baseWarning}`);

  // The run takes minutes and the worktree stays open: a commit made meanwhile was not approved, and exists nowhere else.
  const head = () => git("rev-parse", "HEAD").out;
  if (head() !== sha) return stop(`${worktree} is at ${head()}, but local CI approved ${sha}: publish #${pr} again`);
  // The lock keeps other publications out, but not a merge by hand; a moved base means the green is about another tree.
  const refetched = git("fetch", "-q", "origin", BASE);
  if (refetched.code !== 0) return stop(`could not fetch ${BASE} to compare it with ${sha}: ${refetched.err}`);
  if (git("merge-base", "--is-ancestor", `origin/${BASE}`, sha).code !== 0) {
    return stop(`${BASE} moved during the run: publish #${pr} again`);
  }
  const statuses = gh(
    "api",
    `repos/{owner}/{repo}/commits/${sha}/statuses`,
    "--jq",
    '[.[]|select(.context=="local-ci")][0].state',
  );
  if (statuses.out !== "success") return stop(`local-ci on ${sha} reads "${statuses.out}", not success`);

  const merged = gh("pr", "merge", String(pr), "--merge", "--match-head-commit", sha);
  const confirmed = gh("api", `repos/{owner}/{repo}/pulls/${pr}`, "--jq", ".merged").out === "true";
  if (!confirmed) return stop(`#${pr} did not merge: ${merged.err}`);
  log(`PUBLISHED #${pr} ${sha}`);
  if (head() !== sha || git("status", "--porcelain").out) {
    log(`CLEANUP_SKIPPED ${worktree} has work beyond ${sha}: it and ${branch} stay, here and on the remote.`);
    return 0;
  }
  cleanUp({ branch, worktree, run, log });
  return 0;
}

if (import.meta.main) {
  const [branch, bodyFile] = process.argv.slice(2);
  if (!branch || !bodyFile) {
    console.error("Usage: bun run publish:pr <branch> <description-file>");
    process.exit(2);
  }
  requireLock();
  process.exitCode = await publish({ branch, bodyFile: resolve(bodyFile) });
}
