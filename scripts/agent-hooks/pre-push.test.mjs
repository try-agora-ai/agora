import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  commitsToCheck,
  lintRun,
  parsePushLines,
  projectsToTypecheck,
  refusedRefs,
  typecheckRuns,
} from "./pre-push.mjs";

const PRE_PUSH = fileURLToPath(new URL("./pre-push.mjs", import.meta.url));
const SHA = "a".repeat(40);
const ZERO = "0".repeat(40);

const WORKSPACES = [
  { dir: "packages/contracts", name: "@agora/contracts", typed: true, dependencies: [] },
  { dir: "packages/domain", name: "@agora/domain", typed: true, dependencies: ["@agora/contracts"] },
  { dir: "apps/api", name: "@agora/api", typed: true, dependencies: ["@agora/domain"] },
  { dir: "apps/web", name: "@agora/web", typed: true, dependencies: ["@agora/contracts"] },
  { dir: "apps/solo", name: "@agora/solo", typed: true, dependencies: [] },
  { dir: "apps/none", name: "@agora/none", typed: false, dependencies: [] },
];

test("refuses development and main, deletions included", () => {
  // fails if: a direct push or a deletion reaches an integration branch
  const updates = parsePushLines(
    `refs/heads/x ${SHA} refs/heads/development ${ZERO}\n(delete) ${ZERO} refs/heads/main ${SHA}\nrefs/heads/y ${SHA} refs/heads/y ${ZERO}\n`,
  );
  assert.deepEqual(refusedRefs(updates), ["refs/heads/development", "refs/heads/main"]);
});

test("checks only the commits a branch push publishes", () => {
  // fails if: deleting a branch or pushing a tag runs the checks on a commit that is not being published
  const updates = parsePushLines(
    `(delete) ${ZERO} refs/heads/old ${SHA}\nrefs/tags/v1 ${SHA} refs/tags/v1 ${ZERO}\nrefs/heads/y ${SHA} refs/heads/y ${ZERO}\n`,
  );
  assert.deepEqual(
    commitsToCheck(updates).map(({ remoteRef }) => remoteRef),
    ["refs/heads/y"],
  );
});

for (const [files, expected] of [
  // fails if: a change skips a package it can break, which is the failure the pre-push exists to stop (#816)
  [["apps/solo/src/a.ts"], ["tests", "e2e", "apps/solo"]],
  [["packages/contracts/src/a.ts"], ["tests", "e2e", "packages/contracts", "packages/domain", "apps/web", "apps/api"]],
  [["packages/domain/src/a.ts"], ["tests", "e2e", "packages/domain", "apps/api"]],
  [["apps/web/src/a.tsx"], ["tests", "e2e", "apps/web"]],
  [["tests/a.ts"], ["tests", "e2e"]],
  [["e2e/a.spec.ts"], ["tests", "e2e"]],
  [["apps/none/src/a.ts"], ["tests", "e2e"]],
  [["bun.lock"], ["tests", "e2e", "packages/contracts", "packages/domain", "apps/api", "apps/web", "apps/solo"]],
  [
    ["tsconfig.base.json"],
    ["tests", "e2e", "packages/contracts", "packages/domain", "apps/api", "apps/web", "apps/solo"],
  ],
  [["apps/solo/package.json"], ["tests", "e2e", "apps/solo"]],
  [["docs/a.md"], []],
  [["scripts/a.mjs"], []],
  [["apps/web/public/a.png"], []],
]) {
  test(`typechecks the right projects for ${files}`, () => {
    assert.deepEqual(projectsToTypecheck(files, WORKSPACES), expected);
  });
}

test("checks many projects one thread each, and a few with every core", () => {
  // fails if: seven multi-threaded checks side by side outnumber the cores, which made the domain push 1.6 s slower (#1092)
  assert.deepEqual(typecheckRuns(["tests", "e2e", "apps/web"]), [
    ["check", "-p", "tests"],
    ["check", "-p", "e2e"],
    ["check", "-p", "apps/web"],
  ]);
  for (const args of typecheckRuns(["tests", "e2e", "apps/api", "apps/web"])) assert.equal(args.at(-1), "--threads=1");
});

test("lints on a few threads, so Biome's index of the whole repository leaves the cores to the type checks", () => {
  // fails if: Biome runs one thread per core, spending 20 s of CPU instead of 11 s beside the type checks (#1146)
  const args = lintRun(["packages/domain/src/a.ts"]);
  assert.equal(args.filter((arg) => arg.startsWith("--threads=")).length, 1);
  assert.ok(args.includes("--threads=4"));
  assert.equal(args.at(-1), "packages/domain/src/a.ts");
});

/** A checkout with stand-ins for Biome and Bun: they log their arguments and fail on demand. */
function checkout({ failing, tools = true, file = "apps/one/src/a.ts", biome = "" } = {}) {
  const root = mkdtempSync(join(tmpdir(), "pre-push-"));
  const sh = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const bin = join(root, "node_modules/.bin");
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(root, "apps/one/src"), { recursive: true });
  mkdirSync(join(root, "packages"), { recursive: true });
  for (const tool of tools ? ["biome", "bun"] : []) {
    const exit = failing === tool || failing === "both" ? 1 : 0;
    const before = tool === "biome" ? biome.replaceAll("$LOG", `${root}/.tools.log`) : "";
    writeFileSync(join(bin, tool), `#!/bin/sh\n${before}echo "${tool} $*" >> "${root}/.tools.log"\nexit ${exit}\n`);
    chmodSync(join(bin, tool), 0o755);
  }
  writeFileSync(join(root, ".gitignore"), "node_modules\n.tools.log\n");
  writeFileSync(
    join(root, "apps/one/package.json"),
    JSON.stringify({ name: "@agora/one", scripts: { typecheck: "bun check" } }),
  );
  sh("init", "-q", "-b", "development");
  sh("config", "user.email", "t@example.com");
  sh("config", "user.name", "t");
  sh("add", ".");
  sh("commit", "-qm", "base");
  sh("update-ref", "refs/remotes/origin/development", "HEAD");
  sh("switch", "-qc", "feat/x");
  writeFileSync(join(root, file), "export {};\n");
  sh("add", ".");
  sh("commit", "-qm", "change");
  return { root, head: sh("rev-parse", "HEAD"), sh };
}

// The stand-in `bun` comes first in PATH, so the hook never runs the real one.
const push = (root, line) =>
  spawnSync(process.execPath, [PRE_PUSH], {
    cwd: root,
    input: `${line}\n`,
    encoding: "utf8",
    env: { ...process.env, PATH: `${join(root, "node_modules/.bin")}:${process.env.PATH}` },
  });
const branchPush = (head) => `refs/heads/feat/x ${head} refs/heads/feat/x ${ZERO}`;

test("passes a clean push and checks only the files and projects in it", () => {
  // fails if: the hook stops running a tool, or lints the whole repository and misses the 30 s goal
  const { root, head } = checkout();
  const result = push(root, branchPush(head));
  assert.equal(result.status, 0, result.stderr);
  const log = execFileSync("cat", [join(root, ".tools.log")], { encoding: "utf8" });
  assert.match(log, /^biome ci --error-on-warnings .* apps\/one\/src\/a\.ts$/m);
  assert.match(log, /^bun check -p apps\/one$/m);
});

test("prints how long it took, whether the push passes or not", () => {
  // fails if: nobody can tell what the hook costs, which is how it drifts past its goal (#1092)
  const { root, head } = checkout();
  assert.match(push(root, branchPush(head)).stderr, /^pre-push: ok in \d+\.\ds$/m);
  const refused = checkout({ failing: "bun" });
  assert.match(push(refused.root, branchPush(refused.head)).stderr, /^pre-push: refused in \d+\.\ds$/m);
  const broken = checkout();
  writeFileSync(join(broken.root, "apps/one/package.json"), "{");
  const crashed = push(broken.root, branchPush(broken.head));
  assert.notEqual(crashed.status, 0);
  assert.match(crashed.stderr, /^pre-push: refused in \d+\.\ds$/m);
});

test("lints while the types are checked, not before", () => {
  // fails if: lint and types run one after the other, which costs every push the whole lint time (#1092)
  const waitForBun = `i=0; until grep -q '^bun' "$LOG" 2>/dev/null; do i=$((i+1)); [ $i -gt 100 ] && exit 1; sleep 0.05; done\n`;
  const { root, head } = checkout({ biome: waitForBun });
  const result = push(root, branchPush(head));
  assert.equal(result.status, 0, result.stderr);
});

test("reports a lint failure and a type failure together", () => {
  // fails if: running side by side hides one of the two failures from the author
  const { root, head } = checkout({ failing: "both" });
  const result = push(root, branchPush(head));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /lint or formatting/);
  assert.match(result.stderr, /type errors/);
});

for (const [tool, message] of [
  // fails if: a push with a lint or type error is published
  ["biome", /lint or formatting/],
  ["bun", /type errors/],
]) {
  test(`refuses the push when ${tool} fails`, () => {
    const { root, head } = checkout({ failing: tool });
    const result = push(root, branchPush(head));
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
  });
}

test("refuses a push to development before running anything", () => {
  // fails if: a direct push is judged by its content instead of refused
  const { root, head } = checkout();
  const result = push(root, `refs/heads/feat/x ${head} refs/heads/development ${SHA}`);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /pull request/);
});

test("refuses a commit other than the one checked out", () => {
  // fails if: the checks read one tree and the push publishes another
  const { root, sh } = checkout();
  const other = sh("rev-parse", "HEAD~1");
  const result = push(root, branchPush(other));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /not the checked-out commit/);
});

test("refuses when a file in the push has uncommitted changes", () => {
  // fails if: an error fixed only in the working tree passes the checks and is published anyway
  const { root, head } = checkout();
  writeFileSync(join(root, "apps/one/src/a.ts"), "export const fixed = 1;\n");
  const result = push(root, branchPush(head));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /uncommitted/);
});

test("an uncommitted change elsewhere does not stop the push", () => {
  // fails if: a stray edit in another file gets in the way of an ordinary push
  const { root, head } = checkout();
  writeFileSync(join(root, ".gitignore"), "node_modules\n.tools.log\nmore\n");
  assert.equal(push(root, branchPush(head)).status, 0);
});

test("says to install when the tools are missing and the push has code", () => {
  // fails if: a checkout without node_modules publishes code with no checks at all
  const { root, head } = checkout({ tools: false });
  const result = push(root, branchPush(head));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /bun install/);
});

test("a push of documentation alone needs no tools", () => {
  // fails if: a worktree without bun cannot publish a document, and has no way out since --no-verify is refused
  const { root, sh } = checkout({ tools: false, file: "README.md" });
  const result = push(root, branchPush(sh("rev-parse", "HEAD")));
  assert.equal(result.status, 0, result.stderr);
});

test("a deletion of an ordinary branch passes without the tools", () => {
  // fails if: `branches:prune` stops being able to delete merged branches
  const { root } = checkout();
  assert.equal(push(root, `(delete) ${ZERO} refs/heads/old ${SHA}`).status, 0);
});
