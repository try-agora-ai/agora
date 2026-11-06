import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { findDrift, waitForDeployment } from "./staging-rust.mjs";

const SCRIPT = fileURLToPath(new URL("./staging-rust.mjs", import.meta.url));
const roots = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function git(cwd, ...args) {
  const result = spawnSync(
    "git",
    ["-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function commitRust(repo, content) {
  mkdirSync(join(repo, "rust/crates/core"), { recursive: true });
  writeFileSync(join(repo, "rust/crates/core/Dockerfile"), content);
  git(repo, "add", ".");
  git(repo, "commit", "-qm", content);
  return git(repo, "rev-parse", "HEAD");
}

/** A repository, plus a stand-in CLI that records its calls and answers the listing from a file per service. */
function sandbox() {
  const root = mkdtempSync(join(tmpdir(), "staging-rust-"));
  roots.push(root);
  const repo = join(root, "repo");
  const bin = join(root, "bin");
  mkdirSync(repo);
  mkdirSync(bin);
  git(repo, "init", "-q", "-b", "development");
  const fake = join(bin, "railway");
  writeFileSync(
    fake,
    `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "${root}/calls"
if [ "$1" = up ]; then
  (cd "$2" && find . -type f | sort) > "${root}/uploaded"
  exit "\${FAKE_UP_EXIT:-0}"
fi
service=""
while [ $# -gt 0 ]; do [ "$1" = --service ] && service=$2; shift; done
if [ -n "\${FAKE_STATUS:-}" ]; then
  message=$(sed -n 's/^up .*-m \\(.*\\)$/\\1/p' "${root}/calls" | tail -1)
  printf '[{"id":"d1","status":"%s","meta":{"cliMessage":"%s","skippedReason":"No changes to watched files"}}]' "$FAKE_STATUS" "$message"
else
  cat "${root}/list-$service.json"
fi
`,
  );
  chmodSync(fake, 0o755);
  return {
    root,
    repo,
    run: (args, env = {}) =>
      spawnSync(process.execPath, [SCRIPT, ...args], {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${bin}${delimiter}${process.env.PATH}`,
          STAGING_RUST_POLL_MS: "1",
          STAGING_RUST_SETTLE_MS: "0",
          STAGING_RUST_TIMEOUT_MS: "200",
          ...env,
        },
      }),
    calls: () => {
      try {
        return readFileSync(join(root, "calls"), "utf8");
      } catch {
        return "";
      }
    },
    list: (service, deployments) => writeFileSync(join(root, `list-${service}.json`), JSON.stringify(deployments)),
  };
}

const NO_WAIT = { pollMs: 0, settleMs: 0, timeoutMs: 1000, sleep: () => Promise.resolve() };
const MESSAGE = "rust/ at abc run 1";
const deployment = (status, extra = {}) => ({ id: "d1", status, meta: { cliMessage: MESSAGE, ...extra } });

function listing(...steps) {
  let at = 0;
  return async () => steps[Math.min(at++, steps.length - 1)];
}

// fails if: a deploy that finished SKIPPED counts as published, the silent failure of 2026-11-01 and 2026-11-05
test("a skipped deployment is a failure and says why", async () => {
  const result = await waitForDeployment({
    ...NO_WAIT,
    message: MESSAGE,
    list: listing([deployment("SKIPPED", { skippedReason: "No changes to watched files" })]),
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /SKIPPED/);
  assert.match(result.reason, /No changes to watched files/);
});

// fails if: a build or start failure ends the wait as if it had worked
for (const status of ["FAILED", "CRASHED", "REMOVED"]) {
  test(`a deployment that ends ${status} is a failure`, async () => {
    const result = await waitForDeployment({ ...NO_WAIT, message: MESSAGE, list: listing([deployment(status)]) });
    assert.equal(result.ok, false);
    assert.match(result.reason, new RegExp(status));
  });
}

// fails if: the wait stops at an intermediate state instead of the final one
test("the wait goes through the intermediate states until the final one", async () => {
  const list = listing(
    [],
    [deployment("QUEUED")],
    [deployment("BUILDING")],
    [deployment("DEPLOYING")],
    [deployment("SUCCESS")],
  );
  assert.deepEqual(await waitForDeployment({ ...NO_WAIT, message: MESSAGE, list }), { ok: true, status: "SUCCESS" });
});

// fails if: a service with automatic sleep, which is up and idle right after the deploy, reads as a failure
test("a deployment that went to sleep counts as published", async () => {
  const result = await waitForDeployment({ ...NO_WAIT, message: MESSAGE, list: listing([deployment("SLEEPING")]) });
  assert.deepEqual(result, { ok: true, status: "SLEEPING" });
});

// fails if: an image that dies right after starting (a refused migration, for example) passes as published
test("a deployment that crashes while settling is a failure", async () => {
  let now = 0;
  const result = await waitForDeployment({
    message: MESSAGE,
    pollMs: 1,
    settleMs: 5,
    timeoutMs: 1000,
    now: () => now,
    sleep: async () => {
      now += 1;
    },
    list: listing([deployment("SUCCESS")], [deployment("SUCCESS")], [deployment("CRASHED")]),
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /CRASHED/);
});

// fails if: another deployment of the same service is taken for the one this run uploaded
test("only the deployment with this run's message counts", async () => {
  const other = { id: "d0", status: "SUCCESS", meta: { cliMessage: "rust/ at old run 0" } };
  const result = await waitForDeployment({
    ...NO_WAIT,
    timeoutMs: 3,
    message: MESSAGE,
    list: listing([other]),
    now: (() => {
      let now = 0;
      return () => now++;
    })(),
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /no final state/);
});

// fails if: a deployment stuck in an intermediate state, or never created, waits forever or exits green
test("a wait that never reaches a final state fails on the timeout", async () => {
  let now = 0;
  const result = await waitForDeployment({
    ...NO_WAIT,
    timeoutMs: 3,
    message: MESSAGE,
    list: listing([deployment("BUILDING")]),
    now: () => now++,
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /no final state/);
});

// fails if: the CLI exits 0 on a deployment Railway skipped, because the script stopped reading the final state
test("deploy exits 1 when the deployment is skipped, and uploads the rust/ prefix the watch pattern matches", () => {
  const box = sandbox();
  const commit = commitRust(box.repo, "FROM scratch\n");
  const result = box.run(["deploy", "core", commit], { FAKE_STATUS: "SKIPPED" });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /SKIPPED/);
  assert.match(result.stderr, /No changes to watched files/);
  assert.match(readFileSync(join(box.root, "uploaded"), "utf8"), /^\.\/rust\/crates\/core\/Dockerfile$/m);
});

// fails if: the upload stops naming staging literally, and acts on whatever the machine has linked
test("deploy names staging and the service on every call, and exits 0 on the final success", () => {
  const box = sandbox();
  const commit = commitRust(box.repo, "FROM scratch\n");
  const result = box.run(["deploy", "credentials", commit], { FAKE_STATUS: "SUCCESS" });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const calls = box.calls().trim().split("\n");
  assert.ok(calls.length >= 2);
  for (const call of calls) {
    assert.match(call, /--environment staging/);
    assert.match(call, /--service credentials/);
  }
  assert.match(calls[0], /^up .*--path-as-root/);
  assert.match(calls[0], new RegExp(`rust/ at ${commit}`));
});

// fails if: a refused upload is hidden, as the old `| tail -2` did
test("deploy exits 1 when the upload itself fails, without waiting", () => {
  const box = sandbox();
  const commit = commitRust(box.repo, "FROM scratch\n");
  const result = box.run(["deploy", "core", commit], { FAKE_UP_EXIT: "7", FAKE_STATUS: "SUCCESS" });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.doesNotMatch(box.calls(), /deployment list/);
});

// fails if: the script can reach anything other than the two Rust services
test("anything but the two Rust services is refused before any call", () => {
  const box = sandbox();
  commitRust(box.repo, "FROM scratch\n");
  for (const args of [["deploy", "api"], ["deploy"], ["deploy", "core", "no-such-commit"], ["promote"]]) {
    const result = box.run(args);
    assert.equal(result.status, 2, `${args}: ${result.stdout}${result.stderr}`);
  }
  assert.equal(box.calls(), "");
});

const tree = (commit) => ({ good: "tree-new", same: "tree-new", old: "tree-old" })[commit];
const running = (commit) => [{ status: "SUCCESS", meta: { commitHash: commit } }];

// fails if: a Rust service left behind development goes unnoticed, as the vault did for 7 days
test("a service whose running rust/ differs from development is reported", () => {
  const found = findDrift({
    expectedTree: "tree-new",
    deployments: { core: running("good"), credentials: running("old") },
    treeOf: tree,
  });
  assert.equal(found.length, 1);
  assert.match(found[0], /credentials/);
  assert.match(found[0], /old/);
});

// fails if: a merge outside rust/ reads as drift, because the comparison went back to commits instead of trees
test("a different commit with the same rust/ is not drift, and an upload counts by its message", () => {
  const found = findDrift({
    expectedTree: "tree-new",
    deployments: {
      core: running("same"),
      credentials: [{ status: "SLEEPING", meta: { cliMessage: "rust/ at good run 1" } }],
    },
    treeOf: tree,
  });
  assert.deepEqual(found, []);
});

// fails if: GitHub's SKIPPED for merges outside rust/, the normal case, hides the running deployment or alarms
test("skipped deployments are ignored, and a failed one newer than the running one is reported", () => {
  const skipped = { status: "SKIPPED", meta: { commitHash: "old" } };
  assert.deepEqual(
    findDrift({
      expectedTree: "tree-new",
      deployments: { core: [skipped, ...running("good")], credentials: running("good") },
      treeOf: tree,
    }),
    [],
  );
  const found = findDrift({
    expectedTree: "tree-new",
    deployments: {
      core: [{ status: "FAILED", meta: { commitHash: "good" } }, ...running("good")],
      credentials: running("good"),
    },
    treeOf: tree,
  });
  assert.equal(found.length, 1);
  assert.match(found[0], /core/);
  assert.match(found[0], /FAILED/);
});

// fails if: a service with nothing running, or with a commit nobody can read, passes as being in step
test("a service with no running deployment or no readable commit is reported", () => {
  const found = findDrift({
    expectedTree: "tree-new",
    deployments: { core: [], credentials: [{ status: "SUCCESS", meta: { cliMessage: "by hand" } }] },
    treeOf: tree,
  });
  assert.equal(found.length, 2);
});

// fails if: the drift command exits 0 on a real divergence, or 1 when both services are in step
test("drift exits 1 when a service is behind development and 0 when both match it", () => {
  const box = sandbox();
  const old = commitRust(box.repo, "FROM scratch\n");
  const current = commitRust(box.repo, "FROM scratch # new\n");
  git(box.root, "init", "-q", "--bare", "origin.git");
  git(box.repo, "remote", "add", "origin", join(box.root, "origin.git"));
  git(box.repo, "push", "-q", "origin", "development");
  box.list("core", running(current));
  box.list("credentials", running(old));
  const behind = box.run(["drift"]);
  assert.equal(behind.status, 1, behind.stdout + behind.stderr);
  assert.match(behind.stderr, /credentials/);

  box.list("credentials", running(current));
  const inStep = box.run(["drift"]);
  assert.equal(inStep.status, 0, inStep.stdout + inStep.stderr);
  assert.match(box.calls(), /--environment staging/);
});
