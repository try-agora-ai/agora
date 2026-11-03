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
