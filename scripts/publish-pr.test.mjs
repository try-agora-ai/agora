import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { publish, waitForActions, worktreeOf } from "./publish-pr.mjs";

const BRANCH = "fix/1-thing";
const BODY_NOTE = "the description";

/**
 * A real origin, a real worktree and real git; `gh` and the checks are the scene of each test. `ci` answers for
 * whichever gate judges the run: the Actions CI by default, the local CI with `localCi`.
 */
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
    body: BODY_NOTE,
    base: "development",
    runs: "[]",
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
      if (args[0] === "pr" && args[1] === "view" && args.includes("body")) return asValue(answers.body);
      if (args[0] === "pr" && args[1] === "view" && args.includes("baseRefName")) {
        return asValue(typeof answers.base === "function" ? answers.base() : answers.base);
      }
      if (args[0] === "api" && args[1].includes("/actions/runs")) return asValue(answers.runs);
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
  const ranLocal = [];
  const formatAfters = [];
  const judge = async () => ({
    sha: git(worktree, "rev-parse", "HEAD"),
    lines: [],
    reason: "a job failed",
    ...(typeof ci === "function" ? await ci() : ci),
  });
  const go = (branch = BRANCH, { localCi = false } = {}) =>
    publish(
      { branch, bodyFile: body, localCi },
      {
        run,
        checkout: from === "worktree" ? worktree : main,
        log: (line) => logs.push(line),
        ci: async (pr) => {
          ranCi.push(pr);
          ranLocal.push(pr);
          return judge();
        },
        actions: async ({ pr, sha, formatAfter }) => {
          ranCi.push(pr);
          formatAfters.push(formatAfter);
          assert.equal(sha, git(worktree, "rev-parse", "HEAD"), "Actions is asked about the pushed commit");
          return judge();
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
  return { main, worktree, git, commit, calls, logs, ranCi, ranLocal, formatAfters, go, intact, cleaned, origin };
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
  assert.deepEqual(s.ranLocal, [], "the suite does not run on this machine");
  assert.equal(
    s.calls.some(([command, ...args]) => command === "gh" && String(args[1]).includes("/statuses")),
    false,
    "local-ci is not what is read",
  );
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

// fails if: a checkout behind development runs the local CI with its old plan (#1124), or the stop leaves a trace.
// The branch's own worktree is no exception: ci-plan.mjs is imported when publish:pr starts, before its merge. Only the
// fallback reads that plan: Actions judges with the plan of the commit, so it does not stop.
test("with the local CI, a caller checkout behind development stops before anything happens and says what to do", async (t) => {
  for (const from of ["main", "worktree"]) {
    const s = scene(t, { from });
    const caller = from === "worktree" ? s.worktree : s.main;
    s.commit(s.worktree, "mine\n", "fix: do it");
    writeFileSync(join(s.main, "other.txt"), "theirs\n");
    s.git(s.main, "add", "other.txt");
    s.git(s.main, "commit", "-q", "-m", "fix: other");
    s.git(s.main, "push", "-q", "origin", "HEAD:development");
    if (from === "main") s.git(s.main, "reset", "-q", "--hard", "HEAD~1");
    const head = s.git(s.worktree, "rev-parse", "HEAD");
    assert.equal(await s.go(BRANCH, { localCi: true }), 1, from);
    const said = s.logs.join("\n");
    assert.match(said, new RegExp(`PUBLISH_STOPPED ${caller} is behind origin/development`), from);
    assert.match(said, new RegExp(`git -C ${caller} merge origin/development`), from);
    s.intact();
    assert.equal(s.git(s.worktree, "rev-parse", "HEAD"), head, from);
    assert.deepEqual(s.ranCi, [], from);
    assert.equal(
      s.calls.some(([, ...args]) => args.includes("push")),
      false,
      from,
    );

    s.git(caller, "merge", "-q", "--no-edit", "origin/development");
    s.logs.length = 0;
    assert.equal(await s.go(BRANCH, { localCi: true }), 0, `${from}, once brought up to date`);
  }
  const actions = scene(t);
  actions.commit(actions.worktree, "mine\n", "fix: do it");
  writeFileSync(join(actions.main, "other.txt"), "theirs\n");
  actions.git(actions.main, "add", "other.txt");
  actions.git(actions.main, "commit", "-q", "-m", "fix: other");
  actions.git(actions.main, "push", "-q", "origin", "HEAD:development");
  actions.git(actions.main, "reset", "-q", "--hard", "HEAD~1");
  assert.equal(await actions.go(), 0, "Actions does not use the caller's plan");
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

// fails if: a red CI merges or cleans, or the stop does not say why and what to do
test("a red CI merges nothing, cleans nothing and keeps the pull request open", async (t) => {
  for (const localCi of [false, true]) {
    const red = scene(t, { ci: { ok: false } });
    red.commit(red.worktree, "mine\n", "fix: do it");
    assert.equal(await red.go(BRANCH, { localCi }), 1);
    assert.equal(mergeCalled(red), false);
    red.intact();
    if (!localCi) assert.match(red.logs.join("\n"), /did not pass #42.*a job failed.*gh run rerun.*--local-ci/s);
  }
});

// fails if: the fallback trusts the run's word instead of the status the guard reads on the commit
test("with the local CI, a status other than success on the commit does not merge", async (t) => {
  const pending = scene(t, { gh: { status: "pending" } });
  pending.commit(pending.worktree, "mine\n", "fix: do it");
  assert.equal(await pending.go(BRANCH, { localCi: true }), 1);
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
  assert.match(s.logs.join("\n"), /is at .*, but the Actions CI approved/);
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
  assert.match(red.logs.at(-1), /did not pass.*BASE_RED/s);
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

// fails if: a known surviving mutant reaches main, now that the daily mutation no longer paints the nightly status
// (ADR-0114, amended in #1086), or a promotion goes on without knowing whether that issue is open
test("a promotion stops while the survivors issue is open, or while it cannot be read", async (t) => {
  const open = JSON.stringify([{ number: 900, title: "Mutantes sobreviventes na development" }]);
  const survivors = scene(t, { gh: { nightly: open } });
  assert.equal(await survivors.go("development"), 1);
  assert.match(survivors.logs.join("\n"), /PROMOTION_STOPPED .*#900/);
  assert.equal(
    survivors.calls.some(([command, ...args]) => command === "gh" && args[1] === "create"),
    false,
  );
  const unreadable = scene(t, { gh: { nightly: { code: 1, out: "", err: "gh: 502" } } });
  assert.equal(await unreadable.go("development"), 1);
  assert.match(unreadable.logs.join("\n"), /PROMOTION_STOPPED .*gh: 502/);
  const other = scene(t, { gh: { nightly: JSON.stringify([{ number: 9, title: "Mutantes sobreviventes na web" }]) } });
  assert.equal(await other.go("development"), 0);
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
  const runs = JSON.stringify([
    { id: 30, path: ".github/workflows/pr-format.yml", pull_requests: [7] },
    { id: 31, path: ".github/workflows/pr-format.yml", pull_requests: [8] },
    { id: 32, path: ".github/workflows/ci.yml", pull_requests: [7] },
  ]);
  const again = scene(t, { gh: { list: '[{"number":7}]', body: "the old description", runs } });
  again.commit(again.worktree, "mine\n", "fix: do it");
  assert.equal(await again.go(), 0);
  assert.deepEqual(again.ranCi, ["7"]);
  assert.equal(
    again.calls.some(([command, ...args]) => command === "gh" && args[1] === "create"),
    false,
  );
  const edit = again.calls.findIndex(([command, ...args]) => command === "gh" && args[1] === "edit");
  const push = again.calls.findIndex(([command, ...args]) => command === "git" && args.includes("push"));
  assert.ok(edit !== -1 && edit < push, "the description changes before the push, so its edit cancels no run of it");
  assert.deepEqual(again.formatAfters, [30], "the new description waits for a format run newer than this PR's last");
  const list = again.calls.find(([command, ...args]) => command === "gh" && args[1] === "list" && args[0] === "pr");
  assert.ok(list.join(" ").includes("--base development"), "a pull request into main is never picked up");

  const same = scene(t, { gh: { list: '[{"number":7}]' } });
  same.commit(same.worktree, "mine\n", "fix: do it");
  assert.equal(await same.go(), 0);
  assert.equal(
    same.calls.some(([command, ...args]) => command === "gh" && args[1] === "edit"),
    false,
    "an unchanged description is not edited, so no format run is awaited for it",
  );
  assert.deepEqual(same.formatAfters, [0]);
});

// fails if: a failed read of the runs before the edit counts as "no runs", and the old green format run then passes the
// new description (#1148 review, round 2); or the fallback, used while Actions is down, needs that read
test("runs that cannot be read before an edit stop the publication, except in the fallback", async (t) => {
  const gh = { list: '[{"number":7}]', body: "the old description", runs: { code: 1, out: "", err: "HTTP 502" } };
  const down = scene(t, { gh });
  down.commit(down.worktree, "mine\n", "fix: do it");
  assert.equal(await down.go(), 1);
  assert.match(down.logs.join("\n"), /could not read the Actions runs of .* before updating #7/);
  assert.equal(
    down.calls.some(([command, ...args]) => command === "gh" && args[1] === "edit"),
    false,
  );
  assert.deepEqual(down.ranCi, [], "nothing is awaited");
  down.intact();

  const garbled = scene(t, { gh: { ...gh, runs: "not json" } });
  garbled.commit(garbled.worktree, "mine\n", "fix: do it");
  assert.equal(await garbled.go(), 1, "an unreadable answer is not an empty list either");
  const silent = scene(t, { gh: { ...gh, runs: "" } });
  silent.commit(silent.worktree, "mine\n", "fix: do it");
  assert.equal(await silent.go(), 1, "an empty answer is not an empty list");
  const none = scene(t, { gh: { ...gh, runs: "[]" } });
  none.commit(none.worktree, "mine\n", "fix: do it");
  assert.equal(await none.go(), 0, "a list with no run is read as one");

  const fallback = scene(t, { gh });
  fallback.commit(fallback.worktree, "mine\n", "fix: do it");
  assert.equal(await fallback.go(BRANCH, { localCi: true }), 0);
  assert.deepEqual(fallback.ranLocal, ["7"]);
});

// fails if: a pull request retargeted to main during the run is merged there (#1148 review)
test("a pull request that no longer targets development is not merged", async (t) => {
  const moved = scene(t, { gh: { base: "main" } });
  moved.commit(moved.worktree, "mine\n", "fix: do it");
  assert.equal(await moved.go(), 1);
  assert.match(moved.logs.join("\n"), /now targets "main"/);
  assert.equal(mergeCalled(moved), false);
  moved.intact();
});

// fails if: the CLI takes the fallback flag anywhere but third, or ignores a word it does not know
test("the command line takes the fallback flag only as the third argument", () => {
  const script = join(import.meta.dirname, "publish-pr.mjs");
  for (const args of [
    ["fix/1-x", "--local-ci", "pr.md"],
    ["--local-ci", "fix/1-x", "pr.md"],
    ["fix/1-x", "pr.md", "--other"],
    ["fix/1-x", "pr.md", "--local-ci", "more"],
    ["fix/1-x"],
  ]) {
    const result = spawnSync(process.execPath, [script, ...args], {
      encoding: "utf8",
      env: { ...process.env, AGORA_CI_LOCKED: "" },
    });
    assert.equal(result.status, 2, args.join(" "));
    assert.match(result.stderr, /Usage: bun run publish:pr <branch> <description-file> \[--local-ci\]/);
  }
});

const SHA = "a".repeat(40);
const OTHER = "b".repeat(40);
const CI = ".github/workflows/ci.yml";
const FORMAT = ".github/workflows/pr-format.yml";
const PR = 42;
const runOf = (
  path,
  id,
  conclusion,
  { sha = SHA, status = conclusion ? "completed" : "in_progress", pr = PR, event = "pull_request" } = {},
) => ({
  id,
  path,
  head_sha: sha,
  event,
  pull_requests: [pr],
  status,
  conclusion: conclusion ?? null,
  html_url: `https://github.com/o/r/actions/runs/${id}`,
});

/** Each poll answers the next list of runs; the clock moves one minute per poll. */
async function waitWith(polls, limits = {}) {
  let clock = 0;
  let at = 0;
  const logs = [];
  const asked = [];
  const result = await waitForActions({
    pr: String(PR),
    sha: SHA,
    gh: (...args) => {
      asked.push(args);
      return { code: 0, out: JSON.stringify(polls[Math.min(at++, polls.length - 1)]), err: "" };
    },
    log: (line) => logs.push(line),
    sleep: async () => {
      clock += 60_000;
    },
    now: () => clock,
    appearMs: 3 * 60_000,
    limitMs: 10 * 60_000,
    ...limits,
  });
  return { ...result, logs: logs.join("\n"), asked, polls: at };
}

// fails if: the gate merges before both workflows end, or does not say which runs it used
test("Actions green on the exact commit, in both workflows, passes and names the runs", async () => {
  const green = await waitWith([
    [runOf(CI, 10)],
    [runOf(CI, 10), runOf(FORMAT, 11, "success")],
    [runOf(CI, 10, "success"), runOf(FORMAT, 11, "success")],
  ]);
  assert.equal(green.ok, true);
  assert.equal(green.polls, 3);
  assert.match(green.logs, /ACTIONS_RUN .*ci\.yml 10 https:\/\/github\.com\/o\/r\/actions\/runs\/10/);
  assert.match(green.logs, /ACTIONS_GREEN a+ 10 .*runs\/10 11 .*runs\/11/);
  assert.ok(green.asked[0][1].includes(`head_sha=${SHA}`));
});

// fails if: any run other than green lets the merge through
test("Actions red, cancelled, absent, of another commit or out of time refuses", async () => {
  const cases = {
    red: [[runOf(CI, 10, "failure"), runOf(FORMAT, 11, "success")]],
    "red format": [[runOf(CI, 10, "success"), runOf(FORMAT, 11, "failure")]],
    cancelled: [[runOf(CI, 10, "cancelled"), runOf(FORMAT, 11)]],
    absent: [[]],
    "only one workflow": [[runOf(CI, 10, "success")]],
    "another commit": [[runOf(CI, 10, "success", { sha: OTHER }), runOf(FORMAT, 11, "success", { sha: OTHER })]],
    "out of time": [[runOf(CI, 10), runOf(FORMAT, 11, "success")]],
    "another pull request on the same commit": [
      [runOf(CI, 10, "success", { pr: 7 }), runOf(FORMAT, 11, "success", { pr: 7 })],
    ],
    "another event": [[runOf(CI, 10, "success", { event: "push" }), runOf(FORMAT, 11, "success")]],
    "a green older run, a red newer one": [
      [runOf(CI, 10, "success"), runOf(CI, 12, "failure"), runOf(FORMAT, 11, "success")],
    ],
  };
  for (const [name, polls] of Object.entries(cases)) {
    const { ok, reason } = await waitWith(polls);
    assert.equal(ok, false, name);
    assert.match(reason, new RegExp(SHA), name);
  }
  assert.match((await waitWith(cases.cancelled)).reason, /ended cancelled/);
  assert.match((await waitWith(cases.absent)).reason, /ci\.yml has no run of #42 on a+;.* after 3 min/);
  assert.match(
    (await waitWith(cases["out of time"])).reason,
    /did not end in 10 min: .*ci\.yml run 10 on a+ is in_progress/,
  );
});

// fails if: the cancelled run of an earlier edit stands in for the newer run of the same commit
// fails if: the green format run of the old description passes a description that changed on the same commit (#1148 review)
test("after an edit, only a format run newer than the edit counts", async () => {
  const before = [runOf(CI, 10, "success"), runOf(FORMAT, 11, "success")];
  const after = await waitWith([before, before, [...before, runOf(FORMAT, 13, "success")]], { formatAfter: 11 });
  assert.equal(after.ok, true);
  assert.equal(after.polls, 3, "the old green run did not end the wait");
  assert.match(after.logs, /ACTIONS_GREEN a+ 10 .* 13 /);
  assert.equal((await waitWith([before], { formatAfter: 11 })).ok, false, "with no newer run it stops as absent");
});

test("the newest run of a workflow on the commit is the one that counts", async () => {
  const { ok } = await waitWith([
    [runOf(CI, 10, "success"), runOf(FORMAT, 11, "cancelled"), runOf(FORMAT, 13, "success")],
  ]);
  assert.equal(ok, true);
});
