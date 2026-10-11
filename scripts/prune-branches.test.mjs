import assert from "node:assert/strict";
import { test } from "node:test";
import { parseWorktrees, planPrune } from "./prune-branches.mjs";

const branch = (name, flags = {}) => ({ name, upstreamGone: false, merged: false, ...flags });
const mainWorktree = { path: "/work/agora", branch: "development", main: true };

test("parseWorktrees reads path and branch, and marks the first entry as the main worktree", () => {
  const porcelain = [
    "worktree /work/agora\nHEAD 99dae5e\nbranch refs/heads/development\n",
    "worktree /work/agora-wt-a\nHEAD c4acc02\nbranch refs/heads/feat/12-room-list\n",
    "worktree /work/agora-wt-b\nHEAD b25f579\ndetached\n",
  ].join("\n");
  assert.deepEqual(parseWorktrees(porcelain), [
    { path: "/work/agora", branch: "development", main: true },
    { path: "/work/agora-wt-a", branch: "feat/12-room-list", main: false },
    { path: "/work/agora-wt-b", branch: undefined, main: false },
  ]);
});

test("merged branches are deleted; unmerged ones stay", () => {
  const plan = planPrune({
    branches: [
      branch("development", { merged: true }),
      branch("feat/1-done", { merged: true, upstreamGone: true }),
      branch("feat/2-open"),
      branch("fix/3-squashed", { upstreamGone: true }),
    ],
    worktrees: [mainWorktree],
    currentPath: "/work/agora",
  });
  assert.deepEqual(plan.branches, ["feat/1-done"]);
  assert.deepEqual(plan.worktrees, []);
});

// fails if: the cleanup can delete one of the two fixed branches
test("development and main are never deleted, even when merged and gone from the remote", () => {
  const plan = planPrune({
    branches: [
      branch("development", { merged: true, upstreamGone: true }),
      branch("main", { merged: true, upstreamGone: true }),
    ],
    worktrees: [
      { path: "/work/agora", branch: "feat/9-x", main: true },
      { path: "/work/agora-main", branch: "main", main: false },
      { path: "/work/agora-dev", branch: "development", main: false },
    ],
    currentPath: "/work/agora",
  });
  assert.deepEqual(plan, { worktrees: [], branches: [], kept: [] });
});

test("a worktree goes when its branch tracked a remote branch that no longer exists", () => {
  const plan = planPrune({
    branches: [
      branch("development", { merged: true }),
      branch("feat/1-done", { merged: true, upstreamGone: true }),
      branch("fix/3-squashed", { upstreamGone: true }),
    ],
    worktrees: [
      mainWorktree,
      { path: "/work/agora-wt-1", branch: "feat/1-done", main: false },
      { path: "/work/agora-wt-3", branch: "fix/3-squashed", main: false },
    ],
    currentPath: "/work/agora",
  });
  assert.deepEqual(plan.worktrees, [
    { path: "/work/agora-wt-1", branch: "feat/1-done" },
    { path: "/work/agora-wt-3", branch: "fix/3-squashed" },
  ]);
  assert.deepEqual(plan.branches, ["feat/1-done"]);
  assert.equal(plan.kept.length, 1);
  assert.match(plan.kept[0], /^fix\/3-squashed: its worktree \(\/work\/agora-wt-3\) goes, the branch stays/);
});

// fails if: work that was never pushed can be thrown away
test("a worktree whose branch was never pushed, or is still on the remote, stays, and so does its branch", () => {
  const plan = planPrune({
    branches: [
      branch("development", { merged: true }),
      branch("feat/4-local-only", { merged: true }),
      branch("feat/5-on-remote", { merged: true }),
    ],
    worktrees: [
      mainWorktree,
      { path: "/work/agora-wt-4", branch: "feat/4-local-only", main: false },
      { path: "/work/agora-wt-5", branch: "feat/5-on-remote", main: false },
      { path: "/work/agora-wt-6", branch: undefined, main: false },
    ],
    currentPath: "/work/agora",
  });
  assert.deepEqual(plan.worktrees, []);
  assert.deepEqual(plan.branches, []);
  assert.equal(plan.kept.length, 2);
  assert.match(plan.kept[0], /^feat\/4-local-only: merged, but checked out in a worktree that stays$/);
});

test("the worktree the command runs from and the main worktree are never removed", () => {
  const plan = planPrune({
    branches: [
      branch("feat/1-done", { merged: true, upstreamGone: true }),
      branch("feat/7-here", { merged: true, upstreamGone: true }),
    ],
    worktrees: [
      { path: "/work/agora", branch: "feat/1-done", main: true },
      { path: "/work/agora-wt-7", branch: "feat/7-here", main: false },
    ],
    currentPath: "/work/agora-wt-7",
  });
  assert.deepEqual(plan.worktrees, []);
  assert.deepEqual(plan.branches, []);
});
