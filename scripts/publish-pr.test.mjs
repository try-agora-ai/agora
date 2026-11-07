import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runPr } from "./ci-local.mjs";
import { writeReceipt } from "./mutation-receipt.mjs";
import { publish, worktreeOf } from "./publish-pr.mjs";

const BRANCH = "fix/1-thing";
const BODY_NOTE = "the description";

/** A real origin, a real worktree and real git; `gh` and the checks are the scene of each test. */
function scene(t, { gh = {}, ci = { ok: true }, format = 0, from = "main" } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "publish-pr-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
  const origin = join(dir, "origin.git");
  const main = join(dir, "main");
  const worktree = join(dir, "wt");
  git(dir, "init", "-q", "--bare", "-b", "development", origin);
  git(dir, "clone", "-q", origin, main);
  git(main, "config", "user.email", "t@example.com");
  git(main, "config", "user.name", "T");
  git(main, "commit", "-q", "--allow-empty", "-m", "chore: start");
  writeFileSync(join(main, "shared.txt"), "base\n");
  git(main, "add", "shared.txt");
  git(main, "commit", "-q", "-m", "chore: add");
  git(main, "push", "-q", "origin", "HEAD:development");
  git(main, "worktree", "add", "-q", "-b", BRANCH, worktree);
  const body = join(dir, "body.md");
  writeFileSync(body, BODY_NOTE);
  const commit = (cwd, text, message) => {
    writeFileSync(join(cwd, "shared.txt"), text);
    git(cwd, "add", "shared.txt");
    git(cwd, "commit", "-q", "-m", message);
  };
  const calls = [];
  const logs = [];
  const answers = {
    list: "[]",
    nightly: "[]",
    create: { code: 0, out: "https://github.com/o/r/pull/42" },
    status: "success",
    merge: { code: 0, out: "" },
    merged: "true",
    ...gh,
  };
  const run = (command, args, options = {}) => {
    calls.push([command, ...args]);
    const asValue = (answer) =>
      typeof answer === "string" ? { code: 0, out: answer, err: "" } : { err: "", ...answer };
    if (command === "gh") {
      if (args[0] === "pr" && args[1] === "list") return asValue(answers.list);
      if (args[0] === "issue" && args[1] === "list") return asValue(answers.nightly);
      if (args[0] === "pr" && args[1] === "create") return asValue(answers.create);
      if (args[0] === "pr" && args[1] === "edit") return asValue("");
      if (args[0] === "pr" && args[1] === "merge") {
        return asValue(typeof answers.merge === "function" ? answers.merge() : answers.merge);
      }
      if (args[0] === "api" && args[1].includes("/statuses")) return asValue(answers.status);
      if (args[0] === "api" && args[1].includes("/pulls/")) return asValue(answers.merged);
      throw new Error(`unexpected gh ${args}`);
    }
    if (command === "node") return { code: format, out: "format", err: "" };
    // Without a directory of its own, a command runs where this process is, as it does for real.
    const result = spawnSync(command, args, {
      encoding: "utf8",
      cwd: from === "worktree" ? worktree : main,
      ...options,
    });
    return { code: result.status ?? 1, out: (result.stdout ?? "").trim(), err: (result.stderr ?? "").trim() };
  };
  const ranCi = [];
  const go = (branch = BRANCH) =>
    publish(
      { branch, bodyFile: body },
      {
        run,
        log: (line) => logs.push(line),
        ci: async (pr) => {
          ranCi.push(pr);
          return {
            sha: git(worktree, "rev-parse", "HEAD"),
            lines: [],
            ...(typeof ci === "function" ? await ci() : ci),
          };
        },
      },
    );
  const cleaned = () =>
    calls.some(
      ([command, ...args]) =>
        command === "git" &&
        (args.includes("worktree") || args.includes("--delete") || (args.includes("branch") && args.includes("-D"))) &&
        !args.includes("--porcelain"),
    );
  const intact = () => {
    assert.equal(cleaned(), false, "nothing is cleaned");
    assert.ok(existsSync(worktree), "the worktree stays");
    assert.equal(git(main, "rev-parse", "--verify", BRANCH).length > 0, true, "the local branch stays");
  };
  return { main, worktree, git, commit, calls, logs, ranCi, go, intact, cleaned, origin };
}
const mergeCalled = ({ calls }) => calls.some(([command, ...args]) => command === "gh" && args[1] === "merge");

// fails if: the branch's worktree is not found, or another branch's is taken for it
test("the worktree is found by its exact branch", () => {
  const list =
    "worktree /a\nHEAD 1\nbranch refs/heads/fix/1-thing-2\n\nworktree /b\nHEAD 2\nbranch refs/heads/fix/1-thing\n";
  assert.equal(worktreeOf(BRANCH, list), "/b");
  assert.equal(worktreeOf("gone", list), undefined);
});

// fails if: the published commit is not the CI's, the merge skips the head check, or the cleanup does not happen
test("a green run merges that exact commit and only then cleans up", async (t) => {
  const s = scene(t);
  s.commit(s.worktree, "mine\n", "fix: do it");
  const head = s.git(s.worktree, "rev-parse", "HEAD");
  assert.equal(await s.go(), 0);
  assert.deepEqual(s.ranCi, ["42"]);
  const merge = s.calls.find(([command, ...args]) => command === "gh" && args[1] === "merge");
  assert.deepEqual(merge.slice(1), ["pr", "merge", "42", "--merge", "--match-head-commit", head]);
  const create = s.calls.find(([command, ...args]) => command === "gh" && args[1] === "create");
  assert.ok(create.includes("development") && create.includes("fix: do it"));
  const firstCleanup = s.calls.findIndex(([, ...args]) => args.includes("--delete"));
  assert.ok(firstCleanup > s.calls.indexOf(merge));
  assert.equal(existsSync(s.worktree), false);
  assert.equal(spawnSync("git", ["rev-parse", "--verify", BRANCH], { cwd: s.main }).status, 128);
  assert.equal(s.git(s.main, "ls-remote", "--heads", "origin", BRANCH), "");
});

// fails if: a conflict leaves a half-merged tree, reaches the remote or cleans anything
test("a conflict with development stops, aborts the merge and cleans nothing", async (t) => {
  const s = scene(t);
  s.commit(s.worktree, "mine\n", "fix: do it");
  s.commit(s.main, "theirs\n", "fix: other");
  s.git(s.main, "push", "-q", "origin", "HEAD:development");
  const head = s.git(s.worktree, "rev-parse", "HEAD");
  assert.equal(await s.go(), 1);
  assert.match(s.logs.join("\n"), /conflicts with development/);
  s.intact();
  assert.equal(s.git(s.worktree, "status", "--porcelain"), "");
  assert.equal(s.git(s.worktree, "rev-parse", "HEAD"), head);
  assert.deepEqual(s.ranCi, []);
  assert.equal(
    s.calls.some(([, ...args]) => args.includes("push")),
    false,
  );
});

// fails if: a refused merge is taken as done, and the worktree of unpublished work is deleted
test("a merge that fails cleans nothing", async (t) => {
  const refused = scene(t, { gh: { merge: { code: 1, out: "", err: "head moved" }, merged: "false" } });
  refused.commit(refused.worktree, "mine\n", "fix: do it");
  assert.equal(await refused.go(), 1);
  assert.match(refused.logs.join("\n"), /did not merge: head moved/);
  refused.intact();
});

// fails if: gh's exit code alone is believed: it can answer 0 without the pull request being merged (queues, auto-merge)
test("merged=false from GitHub cleans nothing, even if the merge command said yes", async (t) => {
  const queued = scene(t, { gh: { merged: "false" } });
  queued.commit(queued.worktree, "mine\n", "fix: do it");
  assert.equal(await queued.go(), 1);
  queued.intact();
});

// fails if: a red CI merges or cleans
test("a red local CI merges nothing, cleans nothing and keeps the pull request open", async (t) => {
  const red = scene(t, { ci: { ok: false } });
  red.commit(red.worktree, "mine\n", "fix: do it");
  assert.equal(await red.go(), 1);
  assert.equal(mergeCalled(red), false);
  red.intact();
});

// fails if: the merge trusts the run's word instead of the status the guard reads on the commit
test("a status other than success on the commit does not merge", async (t) => {
  const pending = scene(t, { gh: { status: "pending" } });
  pending.commit(pending.worktree, "mine\n", "fix: do it");
  assert.equal(await pending.go(), 1);
  assert.equal(mergeCalled(pending), false);
  pending.intact();
});

// fails if: the green of an older tree is merged after development moved during the run
test("development moving during the run does not merge", async (t) => {
  let s;
  s = scene(t, {
    ci: () => {
      s.commit(s.main, "theirs\n", "fix: other");
      s.git(s.main, "push", "-q", "origin", "HEAD:development");
      return { ok: true };
    },
  });
  s.git(s.worktree, "commit", "-q", "--allow-empty", "-m", "fix: do it");
  assert.equal(await s.go(), 1);
  assert.match(s.logs.join("\n"), /moved during the run/);
  assert.equal(mergeCalled(s), false);
  s.intact();
});

// fails if: a commit made while the run took minutes is merged around or lost with the branch: it exists nowhere else
test("a commit made during the run stops before the merge", async (t) => {
  let s;
  s = scene(t, {
    ci: () => {
      s.git(s.worktree, "commit", "-q", "--allow-empty", "-m", "fix: one more thing");
      return { ok: true };
    },
  });
  s.commit(s.worktree, "mine\n", "fix: do it");
  assert.equal(await s.go(), 1);
  assert.match(s.logs.join("\n"), /is at .*, but local CI approved/);
  assert.equal(mergeCalled(s), false);
  s.intact();
  assert.equal(s.git(s.worktree, "log", "-1", "--format=%s"), "fix: one more thing");
});

// fails if: work that appears between the merge and the cleanup is deleted: the remote branch, the worktree or the
// local branch was its only copy
test("work that appears during the merge keeps the worktree and both branches", async (t) => {
  const during = {
    "a commit": (s) => s.git(s.worktree, "commit", "-q", "--allow-empty", "-m", "fix: one more thing"),
    "an uncommitted change": (s) => writeFileSync(join(s.worktree, "shared.txt"), "half done\n"),
  };
  for (const [what, act] of Object.entries(during)) {
    let s;
    s = scene(t, {
      gh: {
        merge: () => {
          act(s);
          return { code: 0, out: "" };
        },
      },
    });
    s.commit(s.worktree, "mine\n", "fix: do it");
    assert.equal(await s.go(), 0, what);
    assert.match(s.logs.join("\n"), /PUBLISHED #42/, what);
    assert.match(s.logs.join("\n"), /CLEANUP_SKIPPED/, what);
    s.intact();
    assert.notEqual(s.git(s.main, "ls-remote", "--heads", "origin", BRANCH), "", what);
  }
});

// fails if: a failed fetch compares with a stale development and lets through a tree that was never tested
test("a fetch that fails after the run stops before the merge", async (t) => {
  let s;
  s = scene(t, {
    ci: () => {
      renameSync(s.origin, `${s.origin}.gone`);
      return { ok: true };
    },
  });
  s.commit(s.worktree, "mine\n", "fix: do it");
  assert.equal(await s.go(), 1);
  assert.match(s.logs.join("\n"), /could not fetch development/);
  assert.equal(mergeCalled(s), false);
  s.intact();
});

// fails if: the author reads a red of the base as their own, or a red base stops a pull request that may be its fix
test("a red base warns at the start and on a red run, and does not stop a publication", async (t) => {
  const nightly = JSON.stringify([{ number: 821, title: "Rodada noturna vermelha na development" }]);
  const green = scene(t, { gh: { nightly } });
  green.commit(green.worktree, "mine\n", "fix: do it");
  assert.equal(await green.go(), 0);
  assert.match(green.logs[0], /BASE_RED .*#821/);
  const red = scene(t, { gh: { nightly }, ci: { ok: false } });
  red.commit(red.worktree, "mine\n", "fix: do it");
  assert.equal(await red.go(), 1);
  assert.match(red.logs.at(-1), /local CI is red.*BASE_RED/s);
  const other = scene(t, { gh: { nightly: JSON.stringify([{ number: 9, title: "Rodada noturna vermelha na web" }]) } });
  other.commit(other.worktree, "mine\n", "fix: do it");
  await other.go();
  assert.doesNotMatch(other.logs.join("\n"), /BASE_RED/);
});

// fails if: a successful publication reports a failed cleanup: GitHub deletes the branch with the merge, and the process
// may be running inside the worktree it removes (both happened on #825)
test("a branch GitHub already deleted and a caller inside the worktree are a clean success", async (t) => {
  let s;
  s = scene(t, {
    from: "worktree",
    gh: {
      merge: () => {
        s.git(s.main, "push", "-q", "origin", "--delete", BRANCH);
        return { code: 0, out: "" };
      },
    },
  });
  s.commit(s.worktree, "mine\n", "fix: do it");
  assert.equal(await s.go(), 0);
  assert.doesNotMatch(s.logs.join("\n"), /CLEANUP_INCOMPLETE/);
  assert.equal(existsSync(s.worktree), false);
  assert.equal(spawnSync("git", ["rev-parse", "--verify", BRANCH], { cwd: s.main }).status, 128);
});

// fails if: the tolerance of the deleted branch hides a cleanup that really failed
test("a remote that cannot be reached is still reported", async (t) => {
  let s;
  s = scene(t, {
    gh: {
      merge: () => {
        renameSync(s.origin, `${s.origin}.gone`);
        return { code: 0, out: "" };
      },
    },
  });
  s.commit(s.worktree, "mine\n", "fix: do it");
  assert.equal(await s.go(), 0);
  assert.match(s.logs.join("\n"), /CLEANUP_INCOMPLETE delete the remote branch/);
});

// fails if: a promotion reaches main without the whole suite on that commit, since a pull request shows no other trace
test("a promotion needs the nightly run green on the commit, and is never merged", async (t) => {
  for (const status of ["failure", "pending", "null", ""]) {
    const refused = scene(t, { gh: { status } });
    assert.equal(await refused.go("development"), 1, status);
    assert.match(refused.logs.join("\n"), /PROMOTION_STOPPED .*nightly run/, status);
    assert.equal(
      refused.calls.some(([command, ...args]) => command === "gh" && args[1] === "create"),
      false,
      status,
    );
  }
  const ready = scene(t);
  assert.equal(await ready.go("development"), 0);
  const asked = ready.calls.find(([command, ...args]) => command === "gh" && args[0] === "api");
  assert.ok(asked.join(" ").includes('select(.context=="nightly")'), "local-ci does not stand in for it");
  const create = ready.calls.find(([command, ...args]) => command === "gh" && args[1] === "create");
  assert.deepEqual(create.slice(3, 7), ["--base", "main", "--head", "development"]);
  assert.equal(mergeCalled(ready), false);
  assert.deepEqual(ready.ranCi, []);
  assert.match(ready.logs.join("\n"), /PROMOTION_READY/);
  assert.equal(ready.cleaned(), false);
});

// fails if: uncommitted work goes unpublished and then gets removed, or the description is checked after the push
test("a dirty worktree or a bad description stops before anything leaves the machine", async (t) => {
  const dirty = scene(t);
  writeFileSync(join(dirty.worktree, "shared.txt"), "half done\n");
  assert.equal(await dirty.go(), 1);
  assert.match(dirty.logs.join("\n"), /uncommitted/);
  dirty.intact();
  assert.equal(readFileSync(join(dirty.worktree, "shared.txt"), "utf8"), "half done\n");

  const bad = scene(t, { format: 1 });
  bad.commit(bad.worktree, "mine\n", "fix: do it");
  assert.equal(await bad.go(), 1);
  assert.equal(
    bad.calls.some(([, ...args]) => args.includes("push")),
    false,
  );
  bad.intact();
});

// fails if: publishing again opens a second pull request
test("an open pull request is updated, not opened again", async (t) => {
  const again = scene(t, { gh: { list: '[{"number":7}]' } });
  again.commit(again.worktree, "mine\n", "fix: do it");
  assert.equal(await again.go(), 0);
  assert.deepEqual(again.ranCi, ["7"]);
  assert.equal(
    again.calls.some(([command, ...args]) => command === "gh" && args[1] === "create"),
    false,
  );
  assert.ok(again.calls.some(([command, ...args]) => command === "gh" && args[1] === "edit"));
});

// fails if: the author's receipt is taken for the commit publish:pr made by bringing development in, which was never
// measured, or is not taken when development had nothing new and the commit stayed the one measured (ADR-0108)
test("the author's receipt counts only when bringing development in leaves the commit as it was", async (t) => {
  const state = mkdtempSync(join(tmpdir(), "publish-pr-state-"));
  const previous = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = state;
  t.after(() => {
    process.env.XDG_STATE_HOME = previous;
    rmSync(state, { recursive: true, force: true });
  });
  for (const developmentMoved of [false, true]) {
    const ran = [];
    let s;
    s = scene(t, {
      ci: () =>
        runPr("42", {
          github: {
            read: () => ({
              headRefName: BRANCH,
              headRefOid: s.git(s.worktree, "rev-parse", "HEAD"),
              baseRefName: "development",
              body: BODY_NOTE,
            }),
            status: () => undefined,
          },
          repository: {
            fetch: () => undefined,
            isUpToDate: () => true,
            changedFiles: () => ["shared.txt"],
            mergeBase: (sha) => s.git(s.worktree, "merge-base", "origin/development", sha),
          },
          plan: () => [
            { name: "install", command: ["install"] },
            { name: "test:mutation:changed", command: ["mutation"] },
          ],
          prepare: async () => ({
            dir: s.worktree,
            exec: async ({ name }) => {
              ran.push(name);
              return { code: 0, output: "" };
            },
            note: () => undefined,
            close: async () => undefined,
          }),
          settler: () => async () => ({ passed: false, notes: [] }),
        }),
    });
    s.commit(s.worktree, "mine\n", "fix: do it");
    const measured = s.git(s.worktree, "rev-parse", "HEAD");
    writeReceipt({
      sha: measured,
      clean: true,
      base: s.git(s.worktree, "merge-base", "origin/development", measured),
      exit: 0,
      counts: { Killed: 3 },
      startedAt: "2026-11-07T10:00:00.000Z",
      finishedAt: "2026-11-07T10:06:00.000Z",
    });
    if (developmentMoved) {
      writeFileSync(join(s.main, "other.txt"), "theirs\n");
      s.git(s.main, "add", "other.txt");
      s.git(s.main, "commit", "-q", "-m", "fix: other");
      s.git(s.main, "push", "-q", "origin", "HEAD:development");
    }
    assert.equal(await s.go(), 0, s.logs.join("\n"));
    const merged = s.calls.find(([command, ...args]) => command === "gh" && args[1] === "merge").at(-1);
    if (developmentMoved) {
      assert.notEqual(merged, measured);
      assert.deepEqual(ran, ["install", "pr-format", "test:mutation:changed"]);
      assert.match(s.logs.join("\n"), new RegExp(`runs here: no receipt for ${merged}`));
    } else {
      assert.equal(merged, measured);
      assert.deepEqual(ran, ["install", "pr-format"]);
      assert.match(s.logs.join("\n"), /taken from the author's receipt/);
    }
  }
});
