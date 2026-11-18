// `bun run publish:pr <branch> <description-file>` (#818): the one way to publish. Brings `development` in, runs the
// local CI on the result, opens the pull request and merges it with `local-ci` green on that exact commit (ADR-0087).
// Nothing is cleaned until GitHub says merged=true: any stop before it leaves the worktree and the branch as they were.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { parseEnv } from "node:util";
import { BASE, NIGHTLY_CONTEXT, NIGHTLY_ISSUE, requireLock, runPr } from "./ci-local.mjs";
import { MUTATION_ISSUE } from "./ci-nightly.mjs";

const OWN_INFRA_PREFIX = "agora-wt-";
// The local CI imports its plan from the checkout this file lives in, not from the branch it judges (#1129).
const OWN_CHECKOUT = resolve(import.meta.dirname, "..");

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
  // GitHub may have deleted it with the merge, which is what this step was after.
  const remote = run("git", ["-C", worktree, "push", "origin", "--delete", branch]);
  if (remote.code !== 0 && !/remote ref does not exist/.test(remote.err)) {
    problems.push(`delete the remote branch: ${remote.err}`);
  }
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
  // From the main checkout: this very process may be running inside the worktree that is about to go.
  const main = dirname(run("git", ["-C", worktree, "rev-parse", "--path-format=absolute", "--git-common-dir"]).out);
  attempt("remove the worktree", "git", ["worktree", "remove", worktree], { cwd: main });
  attempt("delete the local branch", "git", ["branch", "-D", branch], { cwd: main });
  for (const problem of problems) log(`CLEANUP_INCOMPLETE ${problem}`);
}

/**
 * `publish:pr development <description>`: the founder's promotion. It opens the pull request into main only with the
 * whole suite green on that exact commit (ADR-0087), and never merges. The guard refuses it to agents, since this
 * process can open what they may not.
 */
function promote({ bodyFile, run, log }) {
  const stop = (reason) => {
    log(`PROMOTION_STOPPED ${reason}`);
    return 1;
  };
  const fetched = run("git", ["fetch", "-q", "origin", BASE]);
  if (fetched.code !== 0) return stop(`could not fetch ${BASE}: ${fetched.err}`);
  const sha = run("git", ["rev-parse", `origin/${BASE}`]).out;
  const nightly = run("gh", [
    "api",
    `repos/{owner}/{repo}/commits/${sha}/statuses`,
    "--jq",
    `[.[]|select(.context=="${NIGHTLY_CONTEXT}")][0].state`,
  ]).out;
  if (nightly !== "success") {
    return stop(`the nightly run on ${sha} reads "${nightly}", not success: run \`bun run ci:nightly\` on it first`);
  }
  // ADR-0114, amended in #1086: the daily mutation runs on another commit than the push, so it cannot paint `nightly`;
  // a survivor still holds the promotion through its open issue.
  const survivors = run("gh", [
    "issue",
    "list",
    "--state",
    "open",
    "--search",
    `"${MUTATION_ISSUE}" in:title`,
    "--json",
    "number,title",
  ]);
  if (survivors.code !== 0) return stop(`could not read the issue "${MUTATION_ISSUE}": ${survivors.err}`);
  const survivor = JSON.parse(survivors.out || "[]").find(({ title }) => title === MUTATION_ISSUE);
  if (survivor) {
    return stop(`"${MUTATION_ISSUE}" (#${survivor.number}) is open: kill the surviving mutants first (ADR-0114)`);
  }
  const open = JSON.parse(
    run("gh", ["pr", "list", "--head", BASE, "--base", "main", "--state", "open", "--json", "number"]).out || "[]",
  );
  const answer = open[0]
    ? run("gh", ["pr", "edit", String(open[0].number), "--body-file", bodyFile])
    : run("gh", [
        "pr",
        "create",
        "--base",
        "main",
        "--head",
        BASE,
        "--title",
        "chore: promote development to main",
        "--body-file",
        bodyFile,
      ]);
  if (answer.code !== 0) return stop(`could not prepare the pull request: ${answer.err}`);
  log(`PROMOTION_READY ${answer.out} at ${sha}. Only the founder merges it.`);
  return 0;
}

/**
 * @param {{ branch: string, bodyFile: string }} target
 * @param {{ run?: typeof realRun, ci?: (pr: string) => Promise<{ ok: boolean, sha: string, lines: string[] }>, log?: (line: string) => void, checkout?: string }} [deps]
 *   `checkout` is where the local CI's scripts come from; by default, this file's own.
 * @returns {Promise<number>} the exit code
 */
export async function publish(
  { branch, bodyFile },
  { run = realRun, ci = runPr, log = console.log, checkout = OWN_CHECKOUT } = {},
) {
  if (branch === BASE) return promote({ bodyFile, run, log });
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
  // ci-plan.mjs was imported when this process started, so the merge below cannot update the plan in use, not even in
  // the branch's own worktree: a caller behind the base would judge the pull request with an older plan (#1124).
  const base = git("rev-parse", `origin/${BASE}`).out;
  if (run("git", ["-C", checkout, "merge-base", "--is-ancestor", base, "HEAD"]).code !== 0) {
    return stop(
      `${checkout} is behind origin/${BASE}, and the local CI would judge ${branch} with its older plan. ` +
        `Bring ${BASE} into it (git -C ${checkout} merge origin/${BASE}) and publish again. ` +
        `A pull request that changes scripts/ci-plan.mjs follows docs/DEVELOPMENT.md.`,
    );
  }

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
