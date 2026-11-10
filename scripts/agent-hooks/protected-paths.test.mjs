import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathsInPatch, protectedReason } from "./protected-paths.mjs";
import { git } from "./run.mjs";

function repository() {
  const root = mkdtempSync(join(tmpdir(), "agent-guard-"));
  const sh = (...args) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
  const add = (path, text = "x\n") => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  sh("init", "-q", "-b", "development");
  sh("config", "user.email", "t@example.com");
  sh("config", "user.name", "t");
  sh("config", "commit.gpgsign", "false");
  add("packages/domain/migrations/0001_old.sql");
  add("rust/crates/core/migrations/0001_old.sql");
  add("skills-lock.json", JSON.stringify({ skills: { shadcn: {} } }));
  sh("add", ".");
  sh("commit", "-qm", "base");
  sh("update-ref", "refs/remotes/origin/development", "HEAD");
  return root;
}

/** A repository whose index also holds one file of each protected kind, and ordinary files around them. */
function withTrackedFiles() {
  const root = repository();
  for (const path of [
    "apps/web/src/components/ui/button.tsx",
    "apps/web/own/a.ts",
    ".agents/skills/shadcn/SKILL.md",
    ".agents/skills/testes/SKILL.md",
  ]) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), "x\n");
  }
  mkdirSync(join(root, "apps/web/dist"), { recursive: true });
  execFileSync("git", ["add", "."], { cwd: root });
  return root;
}

const cases = [
  // fails if: a hand edit reaches a file the project says never changes by hand
  ["packages/domain/migrations/0001_old.sql", /applied migration/],
  ["rust/crates/core/migrations/0001_old.sql", /applied migration/],
  ["packages/domain/migrations/meta/_journal.json", /generated/],
  ["packages/domain/migrations/meta/new.json", /generated/],
  ["apps/web/src/components/ui/button.tsx", /shadcn/],
  [".agents/skills/shadcn/SKILL.md", /skills-lock/],
  [".claude/skills/shadcn/SKILL.md", /skills-lock/],
];
for (const [path, reason] of cases) {
  test(`protects ${path}`, () => {
    const root = repository();
    const block = protectedReason(join(root, path), git);
    assert.match(block?.reason ?? "", reason);
    assert.ok(block.fix.length > 10);
  });
}

for (const path of [
  // fails if: an author cannot edit the migration they just generated (docs/DEVELOPMENT.md allows it)
  "packages/domain/migrations/0002_new.sql",
  "packages/domain/src/schema.ts",
  "apps/web/src/components/room.tsx",
  ".agents/skills/testes/SKILL.md",
  "docs/migrations/notes.md",
]) {
  test(`does not protect ${path}`, () => {
    assert.equal(protectedReason(join(repository(), path), git), null);
  });
}

for (const [path, reason] of [
  // fails if: removing the folder gets past a rule that only reads the files inside it (review of #817)
  ["packages/domain/migrations/meta", /generated/],
  ["apps/web/src/components/ui", /shadcn/],
  [".agents/skills/shadcn", /skills-lock/],
  [".claude/skills/shadcn", /skills-lock/],
]) {
  test(`protects the whole folder ${path}`, () => {
    const root = repository();
    mkdirSync(join(root, path), { recursive: true });
    assert.match(protectedReason(join(root, path), git)?.reason ?? "", reason);
    assert.match(protectedReason(join(root, path), git, { removes: true })?.reason ?? "", reason);
  });
}

for (const [path, reason] of [
  // fails if: removing a parent takes the protected files with it
  ["packages/domain/migrations", /applied migration/],
  ["packages/domain", /applied migration/],
  ["rust/crates/core", /applied migration/],
  ["apps/web/src", /shadcn/],
  [".agents/skills", /skills-lock/],
]) {
  test(`removing ${path} is refused, because of what it holds`, () => {
    const root = withTrackedFiles();
    assert.match(protectedReason(join(root, path), git, { removes: true })?.reason ?? "", reason);
  });
}

test("writing into a parent of a protected folder is free", () => {
  // fails if: `cp a.tsx apps/web/src/components/` is refused because the folder also holds ui/
  const root = withTrackedFiles();
  assert.equal(protectedReason(join(root, "apps/web/src"), git), null);
  assert.equal(protectedReason(join(root, "packages/domain/migrations"), git), null);
});

test("removing a folder with no protected file is free", () => {
  // fails if: cleaning a build folder or an unrelated source folder is refused
  const root = withTrackedFiles();
  assert.equal(protectedReason(join(root, "apps/web/own"), git, { removes: true }), null);
  assert.equal(protectedReason(join(root, "apps/web/dist"), git, { removes: true }), null);
  assert.equal(protectedReason(join(root, ".agents/skills/testes"), git, { removes: true }), null);
});

test("removing a checkout from outside it is free", () => {
  // fails if: cleaning up a whole throwaway checkout is refused for the files it holds
  assert.equal(protectedReason(withTrackedFiles(), git, { removes: true }), null);
});

test("a folder holding only a migration not yet applied can go", () => {
  // fails if: an author cannot throw away the migration they just generated
  const root = withTrackedFiles();
  const dir = join(root, "apps/connectors/migrations");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "0001_new.sql"), "x\n");
  execFileSync("git", ["add", "."], { cwd: root });
  assert.equal(protectedReason(dir, git, { removes: true }), null);
});

test("a path outside any repository is free", () => {
  // fails if: the guard refuses an edit in a scratch folder that only looks like a migrations folder
  const outside = mkdtempSync(join(tmpdir(), "not-a-repo-"));
  assert.equal(protectedReason(join(outside, "migrations/0001.sql"), git), null);
});

test("reads every path a Codex patch touches", () => {
  // fails if: a file in a multi-file patch escapes the check
  const patch = [
    "*** Begin Patch",
    "*** Update File: a/b.ts",
    "@@",
    "-x",
    "+*** Add File: not/a/header.ts",
    "*** Add File: c.ts",
    "+x",
    "*** Delete File: d.ts",
    "*** Update File: e.ts",
    "*** Move to: f.ts",
    "*** End Patch",
  ].join("\n");
  assert.deepEqual(pathsInPatch(patch), ["a/b.ts", "c.ts", "d.ts", "e.ts", "f.ts"]);
});

/** A state folder of its own, as XDG_STATE_HOME names it, with the receipt the mutation run would leave there. */
function stateHome() {
  const state = mkdtempSync(join(tmpdir(), "agent-guard-state-"));
  const receipts = join(state, "agora/ci/mutation-receipts");
  mkdirSync(receipts, { recursive: true });
  writeFileSync(join(receipts, "abc.json"), "{}\n");
  return { env: { XDG_STATE_HOME: state }, state, receipts };
}

for (const [label, path, removes] of [
  // fails if: an agent forges or discards the receipt that ci:local takes in place of a mutation run (ADR-0108, #973)
  ["a receipt", (r) => join(r, "abc.json"), false],
  ["a new receipt", (r) => join(r, "def.json"), false],
  ["the receipts folder", (r) => r, false],
  ["a receipt, removed", (r) => join(r, "abc.json"), true],
  ["the receipts folder, removed", (r) => r, true],
  ["a parent of the receipts folder, removed", (r) => dirname(dirname(r)), true],
]) {
  test(`protects ${label} in the mutation receipts folder`, () => {
    const { env, receipts } = stateHome();
    const block = protectedReason(path(receipts), git, { removes, env });
    assert.match(block?.reason ?? "", /mutation receipt/);
    assert.match(block.fix, /ci-lock\.sh bun run test:mutation:changed/);
  });
}

test("the receipts folder follows XDG_STATE_HOME", () => {
  // fails if: the guard protects a folder the mutation run does not write, and leaves the real one open
  const { env, state, receipts } = stateHome();
  const other = stateHome();
  assert.equal(protectedReason(join(other.receipts, "abc.json"), git, { env }), null);
  assert.ok(protectedReason(join(receipts, "abc.json"), git, { env }));
  assert.equal(protectedReason(join(state, "agora/ci/other.json"), git, { env }), null);
  assert.equal(protectedReason(join(state, "agora/ci/mutation-receipts-old/x.json"), git, { env }), null);
});

test("writing into a parent of the receipts folder is free", () => {
  // fails if: the guard's own error log, beside the receipts, can no longer be cleaned or written
  const { env, state } = stateHome();
  assert.equal(protectedReason(join(state, "agora/ci"), git, { env }), null);
  assert.equal(protectedReason(join(state, "agora/agent-guard-errors.log"), git, { env, removes: true }), null);
});

test("protects the mutation baseline and removal of its parents under XDG_STATE_HOME", () => {
  // fails if: an agent advances or discards the nightly mutation baseline to skip unproven changes (#1017)
  const state = mkdtempSync(join(tmpdir(), "guard-baseline-"));
  const env = { XDG_STATE_HOME: state };
  const baseline = join(state, "agora/ci/mutation-baseline");
  for (const [path, removes] of [
    [baseline, false],
    [baseline, true],
    [dirname(baseline), true],
    [state, true],
  ]) {
    const block = protectedReason(path, git, { env, removes });
    assert.ok(block);
  }
  const block = protectedReason(baseline, git, { env });
  assert.match(block?.reason ?? "", /mutation baseline/);
  assert.match(block.fix, /nightly.*founder.*--seed/);
});

test("the mutation baseline follows the state home and leaves other files free", () => {
  // fails if: the guard protects a different baseline than the nightly writer, or blocks neighboring state files
  const state = mkdtempSync(join(tmpdir(), "guard-baseline-"));
  const env = { XDG_STATE_HOME: state };
  const defaultPath = join(homedir(), ".local/state/agora/ci/mutation-baseline");
  assert.match(protectedReason(defaultPath, git, { env: {} })?.reason ?? "", /mutation baseline/);
  assert.equal(protectedReason(defaultPath, git, { env }), null);
  for (const path of [
    join(state, "agora/ci"),
    join(state, "agora/ci/mutation-baseline-old"),
    join(state, "agora/ci/nightly-mutation.json"),
    join(state, "agora/agent-guard-errors.log"),
  ]) {
    assert.equal(protectedReason(path, git, { env }), null);
  }
});
