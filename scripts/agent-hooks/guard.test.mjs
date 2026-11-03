import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const GUARD = fileURLToPath(new URL("./guard.mjs", import.meta.url));

function guard(input, { env = {}, raw } = {}) {
  const state = mkdtempSync(join(tmpdir(), "guard-state-"));
  const result = spawnSync(process.execPath, [GUARD], {
    input: raw ?? JSON.stringify(input),
    encoding: "utf8",
    env: { ...process.env, XDG_STATE_HOME: state, ...env },
  });
  return { ...result, state };
}

/** A `gh` on PATH that answers one fixed JSON: GitHub is the third party the end-to-end cases fake. */
function fakeGh(answer) {
  const bin = mkdtempSync(join(tmpdir(), "fake-gh-"));
  writeFileSync(join(bin, "gh"), `#!/bin/sh\ncat <<'JSON'\n${JSON.stringify(answer)}\nJSON\n`);
  chmodSync(join(bin, "gh"), 0o755);
  return { PATH: `${bin}${delimiter}${process.env.PATH}` };
}
const pr = (state) => ({
  url: "https://github.com/try-agora-ai/agora/pull/5",
  baseRefName: "development",
  headRefOid: "abc",
  statusCheckRollup: [{ __typename: "StatusContext", context: "local-ci", state }],
});

test("exits 2 with the reason and the right way on stderr", () => {
  // fails if: the harnesses stop treating this as a refusal, since both read exit 2 plus stderr
  const result = guard(
    { tool_name: "Bash", tool_input: { command: "gh pr merge 5" }, cwd: tmpdir() },
    { env: fakeGh(pr("FAILURE")) },
  );
  assert.equal(result.status, 2);
  assert.match(result.stderr, /^Blocked by the agent guard: .*local-ci/);
  assert.match(result.stderr, /\nRight way: /);
});

test("lets a verified merge through in silence", () => {
  // fails if: a green PR cannot be merged, or the guard adds noise to the transcript
  const result = guard(
    { tool_name: "Bash", tool_input: { command: "gh pr merge 5" }, cwd: tmpdir() },
    { env: fakeGh(pr("SUCCESS")) },
  );
  assert.deepEqual([result.status, result.stderr, result.stdout], [0, "", ""]);
});

test("a gh that does not answer blocks the merge, since nothing was confirmed", () => {
  // fails if: GitHub being down turns the merge gate off
  const empty = mkdtempSync(join(tmpdir(), "no-gh-"));
  writeFileSync(join(empty, "gh"), "#!/bin/sh\nexit 1\n");
  chmodSync(join(empty, "gh"), 0o755);
  const result = guard(
    { tool_name: "Bash", tool_input: { command: "gh pr merge 5" }, cwd: tmpdir() },
    { env: { PATH: `${empty}${delimiter}${process.env.PATH}` } },
  );
  assert.equal(result.status, 2);
});

test("a bug in the guard lets the command through and records it, without the command text", () => {
  // fails if: a guard bug stops all agent work, leaves no trace, or writes a possible secret to the log
  const result = guard(undefined, { raw: `{"tool_name":"Bash","command":SECRET-VALUE}` });
  assert.equal(result.status, 0);
  const log = readFileSync(join(result.state, "agora", "agent-guard-errors.log"), "utf8");
  assert.match(log, /SyntaxError/);
  assert.equal(log.includes("SECRET-VALUE"), false);
});

test("a log that cannot be written still lets the command through, and says so", () => {
  // fails if: a full disk or a bad state folder turns a guard bug into a stop for all agent work, in silence
  const stateFile = join(mkdtempSync(join(tmpdir(), "guard-file-")), "not-a-folder");
  writeFileSync(stateFile, "x");
  const result = guard(undefined, { raw: "not json", env: { XDG_STATE_HOME: stateFile } });
  assert.equal(result.status, 0);
  assert.match(result.stderr, /could not record an internal error: ENOTDIR/);
});

test("a state folder that cannot exist does not hang the guard", () => {
  // fails if: a recursive mkdir spins on a path like /proc/nope and holds up every command (review of #817)
  const result = spawnSync(process.execPath, [GUARD], {
    input: "not json",
    encoding: "utf8",
    timeout: 10_000,
    env: { ...process.env, XDG_STATE_HOME: "/proc/nope" },
  });
  assert.deepEqual([result.status, result.signal], [0, null]);
});

test("an rm of a whole protected folder is refused end to end", () => {
  // fails if: the guard does not pass the removal on to the protected-paths check
  const root = repositoryWithAppliedMigration();
  const command = "rm -rf packages/domain/migrations";
  const result = guard({ tool_name: "Bash", tool_input: { command }, cwd: root });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /applied migration/);
});

function realRepository() {
  const root = mkdtempSync(join(tmpdir(), "guard-repo-"));
  for (const args of [
    ["init", "-q"],
    ["config", "user.email", "t@example.com"],
    ["config", "user.name", "t"],
  ]) {
    execFileSync("git", args, { cwd: root });
  }
  return root;
}

test("refuses a commit whose index holds a secret, and allows it once removed", () => {
  // fails if: the scan does not read the real index that `git commit` would record
  const root = realRepository();
  writeFileSync(join(root, "a.ts"), `const t = "ghp_${"a1".repeat(18)}";\n`);
  execFileSync("git", ["add", "a.ts"], { cwd: root });
  const input = { tool_name: "Bash", tool_input: { command: "git commit -m x" }, cwd: root };
  const refused = guard(input);
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /a\.ts:1 \(GitHub token\)/);
  assert.equal(refused.stderr.includes("a1a1"), false);
  writeFileSync(join(root, "a.ts"), "const t = 1;\n");
  execFileSync("git", ["add", "a.ts"], { cwd: root });
  assert.equal(guard(input).status, 0);
});

test("`git commit -a` also reads the tracked changes not yet staged", () => {
  // fails if: -a records a secret the scan never read
  const root = realRepository();
  writeFileSync(join(root, "a.ts"), "ok\n");
  execFileSync("git", ["add", "a.ts"], { cwd: root });
  execFileSync("git", ["commit", "-qm", "base"], { cwd: root });
  writeFileSync(join(root, "a.ts"), `ghp_${"a1".repeat(18)}\n`);
  assert.equal(guard({ tool_name: "Bash", tool_input: { command: "git commit -am x" }, cwd: root }).status, 2);
  assert.equal(guard({ tool_name: "Bash", tool_input: { command: "git commit -m x" }, cwd: root }).status, 0);
});

function repositoryWithAppliedMigration() {
  const root = realRepository();
  mkdirSync(join(root, "packages/domain/migrations"), { recursive: true });
  writeFileSync(join(root, "packages/domain/migrations/0001.sql"), "x\n");
  execFileSync("git", ["add", "."], { cwd: root });
  execFileSync("git", ["commit", "-qm", "base"], { cwd: root });
  execFileSync("git", ["update-ref", "refs/remotes/origin/development", "HEAD"], { cwd: root });
  return root;
}

for (const tool_name of ["Edit", "Write", "MultiEdit"]) {
  test(`${tool_name} in Claude Code cannot touch an applied migration`, () => {
    // fails if: the harness's file tool skips the protection the shell has
    const root = repositoryWithAppliedMigration();
    const file_path = join(root, "packages/domain/migrations/0001.sql");
    assert.equal(guard({ tool_name, tool_input: { file_path }, cwd: root }).status, 2);
    assert.equal(guard({ tool_name, tool_input: { file_path: join(root, "other.ts") }, cwd: root }).status, 0);
  });
}

test("apply_patch in Codex cannot touch an applied migration", () => {
  // fails if: the Codex patch format is not read, and Codex edits what Claude Code cannot
  const root = repositoryWithAppliedMigration();
  const patch = (path) => `*** Begin Patch\n*** Update File: ${path}\n@@\n-x\n+y\n*** End Patch\n`;
  const send = (path) => guard({ tool_name: "apply_patch", tool_input: { command: patch(path) }, cwd: root }).status;
  assert.equal(send("packages/domain/migrations/0001.sql"), 2);
  assert.equal(send("other.ts"), 0);
});

test("a tool it does not know passes", () => {
  // fails if: read-only tools get refused by a guard built for writes
  assert.equal(guard({ tool_name: "Read", tool_input: { file_path: "/x/migrations/0001.sql" } }).status, 0);
});

test("the commit message is read as text", () => {
  // fails if: words in a message set off a rule, which blocks commits about the gates themselves
  const root = realRepository();
  const command = "git commit -m 'never gh pr merge or railway up --no-verify'";
  assert.equal(guard({ tool_name: "Bash", tool_input: { command }, cwd: root }).status, 0);
});
