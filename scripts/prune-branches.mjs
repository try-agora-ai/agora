// Local cleanup of branches and worktrees (ADR-0016): `bun run branches:prune [--dry-run]`.
//
// - runs `git fetch --prune`, also with `--dry-run`: it only updates what this clone knows about the remote;
// - removes the worktrees whose branch tracked a remote branch that no longer exists;
// - deletes the local branches already merged into `origin/development`;
// - never touches `development`, `main`, the current branch or the worktree it runs from.
//
// A worktree with uncommitted changes is not removed: git refuses, and the refusal is reported.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { FIXED_BRANCHES, git } from "./pr-context.mjs";

const MERGED_INTO = "origin/development";

/**
 * @param {string} porcelain output of `git worktree list --porcelain`
 * @returns {{ path: string, branch: string | undefined, main: boolean }[]} the first entry is the main worktree
 */
export function parseWorktrees(porcelain) {
  return porcelain
    .split(/\n\n+/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block, index) => {
      const field = (name) =>
        block
          .split("\n")
          .find((line) => line.startsWith(`${name} `))
          ?.slice(name.length + 1);
      return {
        path: field("worktree") ?? "",
        branch: field("branch")?.replace(/^refs\/heads\//, ""),
        main: index === 0,
      };
    });
}

/**
 * Decides what to remove. It reads nothing from git: everything comes in as data.
 *
 * @param {object} state
 * @param {{ name: string, upstreamGone: boolean, merged: boolean }[]} state.branches local branches;
 *   `upstreamGone`: it tracked a remote branch that was deleted; `merged`: its tip is in `origin/development`
 * @param {{ path: string, branch: string | undefined, main: boolean }[]} state.worktrees
 * @param {string} state.currentPath the worktree the command runs from
 * @returns {{ worktrees: { path: string, branch: string }[], branches: string[], kept: string[] }}
 */
export function planPrune({ branches, worktrees, currentPath }) {
  const byName = new Map(branches.map((branch) => [branch.name, branch]));
  const isFixed = (name) => FIXED_BRANCHES.includes(name);
  const kept = [];

  const removable = [];
  const inUse = new Set();
  for (const worktree of worktrees) {
    const { branch, path } = worktree;
    if (branch === undefined) continue;
    const gone = byName.get(branch)?.upstreamGone === true;
    if (worktree.main || path === currentPath || isFixed(branch) || !gone) inUse.add(branch);
    else removable.push({ path, branch });
  }

  const toDelete = [];
  for (const { name, merged } of branches) {
    if (isFixed(name) || !merged) continue;
    if (inUse.has(name)) kept.push(`${name}: merged, but checked out in a worktree that stays`);
    else toDelete.push(name);
  }
  for (const { path, branch } of removable) {
    if (!byName.get(branch)?.merged) {
      kept.push(
        `${branch}: its worktree (${path}) goes, the branch stays because it is not merged into ${MERGED_INTO}`,
      );
    }
  }
  return { worktrees: removable, branches: toDelete, kept };
}

function readState() {
  const merged = new Set(
    git(["branch", "--format=%(refname:short)", "--merged", MERGED_INTO]).split("\n").filter(Boolean),
  );
  const branches = git(["for-each-ref", "--format=%(refname:short)%09%(upstream:track)", "refs/heads"])
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [name = "", track = ""] = line.split("\t");
      return { name, upstreamGone: track === "[gone]", merged: merged.has(name) };
    });
  return {
    branches,
    worktrees: parseWorktrees(git(["worktree", "list", "--porcelain"])),
    currentPath: git(["rev-parse", "--show-toplevel"]).trim(),
  };
}

/** Runs a git command that changes something; returns the reason when git refuses. */
function attempt(args) {
  try {
    execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return undefined;
  } catch (error) {
    return String(error.stderr ?? error.message).trim();
  }
}

function main(argv) {
  const unknown = argv.filter((arg) => arg !== "--dry-run");
  if (unknown.length > 0) {
    console.error(`Unknown argument: ${unknown.join(" ")}. Usage: bun run branches:prune [--dry-run]`);
    return 2;
  }
  const dryRun = argv.includes("--dry-run");

  git(["fetch", "--prune", "origin"], { stdio: ["ignore", "ignore", "inherit"] });
  try {
    git(["rev-parse", "--verify", "--quiet", MERGED_INTO], { stdio: ["ignore", "ignore", "ignore"] });
  } catch {
    console.error(
      `${MERGED_INTO} does not exist in this clone. Run the command in a clone whose origin has "development".`,
    );
    return 1;
  }
  const plan = planPrune(readState());
  const verb = dryRun ? "would remove" : "removed";
  let failures = 0;

  const failedWorktreeBranches = new Set();
  for (const { path, branch } of plan.worktrees) {
    // Without --force: git refuses a worktree with uncommitted or untracked files.
    const refusal = dryRun ? undefined : attempt(["worktree", "remove", path]);
    if (refusal) {
      failures += 1;
      failedWorktreeBranches.add(branch);
      console.error(`worktree ${path} (${branch}) was not removed: ${refusal}`);
    } else {
      console.log(`${verb} worktree ${path} (${branch}: no longer on the remote)`);
    }
  }
  for (const branch of plan.branches) {
    if (failedWorktreeBranches.has(branch)) continue;
    // -D, not -d: -d compares with HEAD or the upstream, and the plan already checked the merge into development.
    const refusal = dryRun ? undefined : attempt(["branch", "-D", branch]);
    if (refusal) {
      failures += 1;
      console.error(`branch ${branch} was not deleted: ${refusal}`);
    } else {
      console.log(`${verb} branch ${branch} (merged into ${MERGED_INTO})`);
    }
  }
  for (const line of plan.kept) console.log(`kept ${line}`);
  if (plan.worktrees.length === 0 && plan.branches.length === 0) console.log("branches:prune: nothing to remove");
  if (failures > 0) {
    console.error(
      "\nCommit, stash or discard the changes in the worktrees above and run `bun run branches:prune` again.",
    );
    return 1;
  }
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
