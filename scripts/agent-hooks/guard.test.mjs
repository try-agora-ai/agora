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

/** A `gh` on PATH that answers the PR to `pr view` and its runs to `api`: GitHub is the third party faked here. */
function fakeGh({ pr: view, runs }) {
  const bin = mkdtempSync(join(tmpdir(), "fake-gh-"));
  writeFileSync(
    join(bin, "gh"),
    `#!/bin/sh\nif [ "$1" = api ]; then\ncat <<'JSON'\n${JSON.stringify(runs)}\nJSON\nelse\ncat <<'JSON'\n${JSON.stringify(view)}\nJSON\nfi\n`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  return { PATH: `${bin}${delimiter}${process.env.PATH}` };
}
const run = (id, path, conclusion) => ({
  id,
  path,
  head_sha: "abc",
  event: "pull_request",
  status: "completed",
  conclusion,
  html_url: `https://github.com/try-agora-ai/agora/actions/runs/${id}`,
  pull_requests: [5],
});
const pr = (conclusion) => ({
  pr: { url: "https://github.com/try-agora-ai/agora/pull/5", number: 5, baseRefName: "development", headRefOid: "abc" },
  runs: [run(1, ".github/workflows/ci.yml", conclusion), run(2, ".github/workflows/pr-format.yml", "success")],
});

test("exits 2 with the reason and the right way on stderr", () => {
  // fails if: the harnesses stop treating this as a refusal, since both read exit 2 plus stderr
  const result = guard(
    { tool_name: "Bash", tool_input: { command: "gh pr merge 5" }, cwd: tmpdir() },
    { env: fakeGh(pr("failure")) },
  );
  assert.equal(result.status, 2);
  assert.match(result.stderr, /^Blocked by the agent guard: the Actions CI is not green/);
  assert.match(result.stderr, /\nRight way: /);
});

test("lets a verified merge through in silence", () => {
  // fails if: a green PR cannot be merged, or the guard adds noise to the transcript
  const result = guard(
    { tool_name: "Bash", tool_input: { command: "gh pr merge 5" }, cwd: tmpdir() },
    { env: fakeGh(pr("success")) },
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

function repositoryWithOwnSnapshot() {
  const root = repositoryWithAppliedMigration();
  const meta = "packages/domain/migrations/meta";
  mkdirSync(join(root, meta), { recursive: true });
  writeFileSync(join(root, meta, "0001_snapshot.json"), "{}\n");
  writeFileSync(join(root, meta, "_journal.json"), "{}\n");
  execFileSync("git", ["add", "."], { cwd: root });
  execFileSync("git", ["commit", "-qm", "base snapshots"], { cwd: root });
  execFileSync("git", ["update-ref", "refs/remotes/origin/development", "HEAD"], { cwd: root });
  execFileSync("git", ["update-ref", "refs/remotes/origin/main", "HEAD"], { cwd: root });
  writeFileSync(join(root, meta, "0002_snapshot.json"), "{}\n");
  writeFileSync(join(root, "packages/domain/migrations/0002_own.sql"), "select 1;\n");
  execFileSync("git", ["add", "."], { cwd: root });
  execFileSync("git", ["commit", "-qm", "branch migration"], { cwd: root });
  return root;
}

test("git rm can discard the branch snapshot before generating the migration again", () => {
  // fails if: the documented migration renumbering cannot remove the branch's generated snapshot
  const root = repositoryWithOwnSnapshot();
  const command = "git rm -fq -- packages/domain/migrations/meta/0002_snapshot.json";
  const result = guard({ tool_name: "Bash", tool_input: { command }, cwd: root });
  assert.deepEqual([result.status, result.stderr, result.stdout], [0, "", ""]);
});

test("git rm cannot use a branch snapshot as a file listing base paths to remove", () => {
  // fails if: the exception protects the pathspec source while Git deletes the base snapshot named inside it
  const root = repositoryWithOwnSnapshot();
  const own = "packages/domain/migrations/meta/0002_snapshot.json";
  const base = "packages/domain/migrations/meta/0001_snapshot.json";
  writeFileSync(join(root, own), `${JSON.stringify(base)}\n`);
  execFileSync("git", ["add", own], { cwd: root });
  execFileSync("git", ["commit", "-qm", "pathspec source"], { cwd: root });
  const command = `git rm -f --pathspec-from-file ${own}`;
  const result = guard({ tool_name: "Bash", tool_input: { command }, cwd: root });
  execFileSync("git", ["rm", "-f", "--pathspec-from-file", own], { cwd: root });
  assert.equal(
    execFileSync("git", ["diff", "--cached", "--name-status"], { cwd: root, encoding: "utf8" }),
    `D\t${base}\n`,
  );
  assert.equal(result.status, 2);
});

for (const args of [
  "-f --pathspec-from-file=packages/domain/migrations/meta/0002_snapshot.json",
  "-f --pathspec-from-fi packages/domain/migrations/meta/0002_snapshot.json",
  "-f --pathspec-from-file -",
  "-f --pathspec-from-file=-",
  "-f --pathspec-file-nul --pathspec-from-file=-",
  "-f --pathspec-file-nul packages/domain/migrations/meta/0002_snapshot.json",
  "-f --pathspec-file-n packages/domain/migrations/meta/0002_snapshot.json",
  "--cached packages/domain/migrations/meta/0002_snapshot.json",
  "-n packages/domain/migrations/meta/0002_snapshot.json",
  "-f packages/domain/migrations/meta/0002_snapshot.json ':(literal)packages/domain/migrations/meta/0001_snapshot.json'",
]) {
  test(`snapshot cleanup refuses indirect paths and arguments outside its allowlist: ${args}`, () => {
    // fails if: an option or pathspec changes the deletion targets behind the snapshot cleanup exception
    const root = repositoryWithOwnSnapshot();
    const command = `git rm ${args}`;
    assert.equal(guard({ tool_name: "Bash", tool_input: { command }, cwd: root }).status, 2);
  });
}

for (const command of [
  "env git rm -f --pathspec-from-file=packages/domain/migrations/meta/0002_snapshot.json",
  "/usr/bin/git rm -f --pathspec-from-file=-",
  "git rm -f --pathspec-from-file=/dev/stdin <<'PATHS'\npackages/domain/migrations/meta/0001_snapshot.json\nPATHS",
]) {
  test(`git rm refuses pathspec input behind a wrapper or from stdin: ${command}`, () => {
    // fails if: an attached pathspec option hides the source from the ordinary protected-path checks
    const root = repositoryWithOwnSnapshot();
    assert.equal(guard({ tool_name: "Bash", tool_input: { command }, cwd: root }).status, 2);
  });
}

test("renumbering does not allow hand writes or removal of base and uncommitted snapshots", () => {
  // fails if: the cleanup exception permits editing metadata or deleting snapshots outside the branch's commits
  const root = repositoryWithOwnSnapshot();
  const own = "packages/domain/migrations/meta/0002_snapshot.json";
  const staged = "packages/domain/migrations/meta/0003_snapshot.json";
  writeFileSync(join(root, staged), "{}\n");
  execFileSync("git", ["add", staged], { cwd: root });
  for (const command of [
    `echo '{}' > ${own}`,
    `sed -i s/a/b/ ${own}`,
    "echo '{}' > packages/domain/migrations/meta/0003_snapshot.json",
    "echo changed > packages/domain/migrations/0001.sql",
    `rm -f ${own}`,
    `git rm -fq -- ${own} > ${own}`,
    `git rm -fq -- ${own} && echo '{}' > ${own}`,
    `git rm -fq -- ${own} packages/domain/migrations/meta/0001_snapshot.json`,
    "git rm -fq -- packages/domain/migrations/meta/0001_snapshot.json",
    "git rm -fq -- packages/domain/migrations/0001.sql",
    "git rm -rq -- packages/domain/migrations/meta",
    "git rm -fq -- packages/domain/migrations/meta/_journal.json",
    "git rm -fq -- packages/domain/migrations/meta/0003_snapshot.json",
  ]) {
    assert.equal(guard({ tool_name: "Bash", tool_input: { command }, cwd: root }).status, 2, command);
  }
  for (const tool_name of ["Edit", "Write", "MultiEdit"]) {
    assert.equal(guard({ tool_name, tool_input: { file_path: own }, cwd: root }).status, 2, tool_name);
    assert.equal(guard({ tool_name, tool_input: { file_path: staged }, cwd: root }).status, 2, tool_name);
  }
  for (const operation of ["Add", "Update", "Delete"]) {
    const patch = `*** Begin Patch\n*** ${operation} File: ${own}\n*** End Patch\n`;
    assert.equal(guard({ tool_name: "apply_patch", tool_input: { patch }, cwd: root }).status, 2, operation);
  }
});

test("the documented migration renumbering commands pass the guard and discard only branch files", () => {
  // fails if: restoring the base, cleaning the branch additions, or calling the generator is refused
  const root = repositoryWithOwnSnapshot();
  const guide = readFileSync(new URL("../../docs/DEVELOPMENT.md", import.meta.url), "utf8");
  const section = guide.split("## Número repetido de migration ou de ADR\n")[1];
  const command = /```bash\n([\s\S]*?)```/.exec(section)[1].replace("<name>", "renumbered");
  assert.deepEqual(guard({ tool_name: "Bash", tool_input: { command }, cwd: root }).status, 0);
  execFileSync("bash", ["-c", command.split("bun run db:generate")[0]], { cwd: root, stdio: "pipe" });
  assert.equal(
    execFileSync("git", ["diff", "--cached", "--name-only", "origin/development"], { cwd: root, encoding: "utf8" }),
    "",
  );
});

for (const base of ["origin/development", "origin/main"]) {
  test(`git rm cannot discard the snapshot once it exists in ${base}`, () => {
    // fails if: a branch snapshot remains removable after an integration base has adopted it
    const root = repositoryWithOwnSnapshot();
    execFileSync("git", ["update-ref", `refs/remotes/${base}`, "HEAD"], { cwd: root });
    const command = "git rm -fq -- packages/domain/migrations/meta/0002_snapshot.json";
    const result = guard({ tool_name: "Bash", tool_input: { command }, cwd: root });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /docs\/DEVELOPMENT\.md/);
  });
}

test("snapshot cleanup requires a readable development base", () => {
  // fails if: a missing base turns an unverified snapshot into a removable branch addition
  const root = repositoryWithOwnSnapshot();
  execFileSync("git", ["update-ref", "-d", "refs/remotes/origin/development"], { cwd: root });
  const command = "git rm -fq -- packages/domain/migrations/meta/0002_snapshot.json";
  assert.equal(guard({ tool_name: "Bash", tool_input: { command }, cwd: root }).status, 2);
});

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

/** The receipts folder under the guard's own XDG_STATE_HOME, with one receipt in it. */
function receiptsIn(state) {
  const receipts = join(state, "agora/ci/mutation-receipts");
  mkdirSync(receipts, { recursive: true });
  writeFileSync(join(receipts, "abc.json"), "{}\n");
  return receipts;
}

for (const tool_name of ["Edit", "Write", "MultiEdit"]) {
  test(`${tool_name} cannot write a mutation receipt, and is told how to get one`, () => {
    // fails if: an agent forges the receipt that ci:local takes in place of a mutation run (ADR-0108, #973)
    const state = mkdtempSync(join(tmpdir(), "guard-receipts-"));
    const file_path = join(receiptsIn(state), "abc.json");
    const result = guard({ tool_name, tool_input: { file_path }, cwd: tmpdir() }, { env: { XDG_STATE_HOME: state } });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /mutation receipt/);
    assert.match(result.stderr, /Right way: .*scripts\/ci-lock\.sh bun run test:mutation:changed/);
  });
}

test("apply_patch in Codex cannot write a mutation receipt", () => {
  // fails if: Codex forges a receipt that Claude Code cannot
  const state = mkdtempSync(join(tmpdir(), "guard-receipts-"));
  const path = join(receiptsIn(state), "def.json");
  const command = `*** Begin Patch\n*** Add File: ${path}\n+{}\n*** End Patch\n`;
  const result = guard(
    { tool_name: "apply_patch", tool_input: { command }, cwd: tmpdir() },
    { env: { XDG_STATE_HOME: state } },
  );
  assert.equal(result.status, 2);
});

for (const command of [
  "echo '{\"exit\":0}' > $XDG_STATE_HOME/agora/ci/mutation-receipts/abc.json",
  "cp /tmp/r.json $XDG_STATE_HOME/agora/ci/mutation-receipts/def.json",
  "mv $XDG_STATE_HOME/agora/ci/mutation-receipts/abc.json /tmp/x",
  "rm -rf $XDG_STATE_HOME/agora/ci",
  "echo x | tee $XDG_STATE_HOME/agora/ci/mutation-receipts/abc.json",
  "sed -i s/1/0/ $XDG_STATE_HOME/agora/ci/mutation-receipts/abc.json",
]) {
  test(`a shell write to a mutation receipt is refused end to end: ${command}`, () => {
    // fails if: a shell write reaches the receipts that the Write tool cannot
    const state = mkdtempSync(join(tmpdir(), "guard-receipts-"));
    receiptsIn(state);
    const result = guard(
      { tool_name: "Bash", tool_input: { command }, cwd: tmpdir() },
      { env: { XDG_STATE_HOME: state } },
    );
    assert.equal(result.status, 2);
    assert.match(result.stderr, /mutation receipt.*\nRight way: .*test:mutation:changed/);
  });
}

for (const command of [
  "cat $XDG_STATE_HOME/agora/ci/mutation-receipts/abc.json",
  "jq .exit $XDG_STATE_HOME/agora/ci/mutation-receipts/abc.json",
  "ls $XDG_STATE_HOME/agora/ci/mutation-receipts",
]) {
  test(`reading a mutation receipt passes: ${command}`, () => {
    // fails if: an agent cannot see why ci:local took or refused a receipt
    const state = mkdtempSync(join(tmpdir(), "guard-receipts-"));
    receiptsIn(state);
    const result = guard(
      { tool_name: "Bash", tool_input: { command }, cwd: tmpdir() },
      { env: { XDG_STATE_HOME: state } },
    );
    assert.deepEqual([result.status, result.stderr], [0, ""]);
  });
}

function baselineState() {
  const home = mkdtempSync(join(tmpdir(), "guard-baseline-"));
  const state = join(home, ".local/state");
  return { env: { HOME: home, XDG_STATE_HOME: state }, path: join(state, "agora/ci/mutation-baseline") };
}

for (const tool_name of ["Edit", "Write", "MultiEdit", "NotebookEdit"]) {
  test(`${tool_name} cannot write the mutation baseline`, () => {
    // fails if: a file tool can advance the baseline without the nightly mutation proving the changes (#1017)
    const { env, path } = baselineState();
    const result = guard({ tool_name, tool_input: { file_path: path }, cwd: tmpdir() }, { env });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /mutation baseline.*\nRight way: .*nightly.*founder.*--seed/);
  });
}

for (const change of ["Add", "Update", "Delete", "Move from", "Move to"]) {
  test(`apply_patch cannot touch the mutation baseline through ${change}`, () => {
    // fails if: any path in a Codex patch escapes the protection applied to Claude Code file tools (#1017)
    const { env, path } = baselineState();
    const lines =
      change === "Move from"
        ? [`*** Update File: ${path}`, "*** Move to: /tmp/baseline-copy"]
        : change === "Move to"
          ? ["*** Update File: /tmp/baseline-copy", `*** Move to: ${path}`]
          : [`*** ${change} File: ${path}`];
    const command = ["*** Begin Patch", ...lines, "*** End Patch"].join("\n");
    const result = guard({ tool_name: "apply_patch", tool_input: { command }, cwd: tmpdir() }, { env });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /mutation baseline/);
  });
}

for (const command of [
  "echo abc > ~/.local/state/agora/ci/mutation-baseline",
  "echo abc >> $HOME/.local/state/agora/ci/mutation-baseline",
  `echo abc | tee "\${XDG_STATE_HOME}/agora/ci/mutation-baseline"`,
  "cp /tmp/baseline $XDG_STATE_HOME/agora/ci/mutation-baseline",
  "mv $XDG_STATE_HOME/agora/ci/mutation-baseline /tmp/baseline",
  "mv /tmp/baseline $XDG_STATE_HOME/agora/ci/mutation-baseline",
  "rm -f $XDG_STATE_HOME/agora/ci/mutation-baseline",
  "rm -rf $XDG_STATE_HOME/agora/ci",
  "sed -i s/abc/def/ $XDG_STATE_HOME/agora/ci/mutation-baseline",
  "cd $XDG_STATE_HOME/agora/ci && rm mutation-baseline",
  "cd ~ && echo abc > .local/state/agora/ci/mutation-baseline",
  "node scripts/mutation-nightly.mjs --seed origin/development",
  'node -e \'require("fs").writeFileSync(process.env.XDG_STATE_HOME+"/agora/ci/mutation-baseline","{}")\'',
  'node -e \'import("./scripts/mutation-nightly.mjs").then(m=>m.writeBaseline({sha:"abc"}))\'',
]) {
  test(`a shell write to the mutation baseline is refused end to end: ${command}`, () => {
    // fails if: a shell write reaches the baseline that file tools cannot touch (#1017)
    const { env } = baselineState();
    const result = guard({ tool_name: "Bash", tool_input: { command }, cwd: tmpdir() }, { env });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Blocked by the agent guard: /);
  });
}

for (const command of [
  "cat $XDG_STATE_HOME/agora/ci/mutation-baseline",
  "jq .sha ~/.local/state/agora/ci/mutation-baseline",
  "ls $HOME/.local/state/agora/ci/mutation-baseline",
  "cp $XDG_STATE_HOME/agora/ci/mutation-baseline /tmp/baseline-copy",
  "bun run ci:nightly",
]) {
  test(`reading the mutation baseline or running the normal nightly passes: ${command}`, () => {
    // fails if: agents cannot inspect the baseline or run the normal nightly when the founder requests it (#1017)
    const { env } = baselineState();
    const result = guard({ tool_name: "Bash", tool_input: { command }, cwd: tmpdir() }, { env });
    assert.deepEqual([result.status, result.stderr], [0, ""]);
  });
}
