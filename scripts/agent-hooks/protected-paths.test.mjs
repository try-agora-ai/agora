import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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
