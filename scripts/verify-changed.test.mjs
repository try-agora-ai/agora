import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

// fails if: verification is missing or runs tests from workspaces outside the diff
test("a single package selects only its tests after all static checks and typechecks", async () => {
  assert.ok(existsSync(new URL("./verify-changed.mjs", import.meta.url)), "verify-changed must exist");
  const { verificationSteps } = await import("./verify-changed.mjs");
  const steps = verificationSteps(["packages/telemetry/src/index.ts"]);
  assert.deepEqual(
    steps.map((step) => step.name),
    ["static", "typecheck", "test packages/telemetry"],
  );
  assert.deepEqual(steps[2].command, ["bun", "run", "--filter", "@agora/telemetry", "test"]);
  assert.deepEqual(steps[1].command, ["bun", "run", "typecheck"]);
  assert.equal(steps[0].command[0], "bash");
  assert.equal(
    steps[0].command[2],
    "bun run check:node && bun run lint && bun run check:deps && bun run check:boundaries && bun run check:unused && bun run check:patterns && bun run check:glossary && bun run check:skills && bun run check:agents && bun run check:tokens && bun run check:docs && bun run check:core-schemas && bun run check:dust && bun run check:fake-api-reads",
  );
});

// fails if: author verification still runs e2e for a changed spec (#842, ADR-0092)
test("changed runtime and specs keep their checks without executing e2e", async () => {
  const { verificationSteps } = await import("./verify-changed.mjs");
  assert.deepEqual(
    verificationSteps(["apps/web/src/App.tsx", "e2e/room-viva.spec.ts"]).map(({ name }) => name),
    ["static", "typecheck", "test apps/web"],
  );
});

// fails if: a change of a contract leaves out the tests of the packages that import it, which validate their answers
// by it (#678, the break of #642), or a change elsewhere starts selecting them
test("a change in packages/contracts selects the tests of every package that depends on the contracts", async () => {
  const { verificationSteps } = await import("./verify-changed.mjs");
  assert.deepEqual(
    verificationSteps(["packages/contracts/src/tools.ts"]).map((step) => step.name),
    [
      "static",
      "typecheck",
      "test apps/api",
      "test apps/call-bridge",
      "test apps/connectors",
      "test apps/meeting-gateway",
      "test apps/run-worker",
      "test apps/web",
      "test packages/contracts",
      "test packages/domain",
    ],
  );
  assert.deepEqual(
    verificationSteps(["apps/web/src/screens/Work.tsx"]).map((step) => step.name),
    ["static", "typecheck", "test apps/web"],
  );
});

// fails if: the static phase delegates to full verify and runs tests or builds outside the diff
test("static verification excludes test, build and full verify commands", async () => {
  const { verificationSteps } = await import("./verify-changed.mjs");
  const command = verificationSteps([])[0].command.join(" ");
  assert.doesNotMatch(command, /verify\.mjs|bun run (?:test|build|verify|check:bundle|typecheck)\b/);
});

// fails if: documentation-only changes trigger workspace suites, including a package README
test("documentation-only and empty diffs keep static checks and typechecks without package tests", async () => {
  const { verificationSteps } = await import("./verify-changed.mjs");
  for (const files of [[], ["docs/REVIEW.md", "AGENTS.md", "packages/domain/README.md"]]) {
    assert.deepEqual(
      verificationSteps(files).map((step) => step.name),
      ["static", "typecheck"],
    );
  }
});

// fails if: diff-specific checks are omitted or always enabled, or changed specs run e2e (#842, ADR-0092)
test("special paths select only their matching verification steps", async () => {
  const { verificationSteps } = await import("./verify-changed.mjs");
  for (const [files, expected] of [
    [["scripts/check-docs.mjs"], ["test:scripts", "test:latency-startup"]],
    [["e2e/support/stack.ts"], ["test:scripts", "test:latency-startup"]],
    [["experiments/latency-lab/lab.mjs"], ["test:scripts", "test:latency-startup"]],
    [["rust/core/src/lib.rs"], ["rust"]],
    [["architecture/model.c4"], ["architecture"]],
    [["docker/api.Dockerfile"], ["images"]],
    [["docker/nginx.conf"], ["images"]],
    [["scripts/smoke-images.sh"], ["test:scripts", "test:latency-startup", "images"]],
    [["e2e/room-viva.spec.ts", "e2e/removed.spec.ts"], []],
    [["tests/setup.integration.ts", "e2e/playwright.config.ts"], []],
    [["packages/domain-old/file.ts", "apps/api-other/file.ts"], []],
    [
      ["apps/api/src/app.ts", "packages/domain/src/deps.ts", "packages/domain-old/file.ts"],
      ["test apps/api", "test packages/domain"],
    ],
  ]) {
    assert.deepEqual(
      verificationSteps(files)
        .slice(2)
        .map((step) => step.name),
      expected,
      files.join(", "),
    );
  }
  assert.deepEqual(verificationSteps(["scripts/check-docs.mjs"]).at(-2).command, ["bun", "run", "test:scripts"]);
  assert.deepEqual(verificationSteps(["scripts/check-docs.mjs"]).at(-1).command, [
    "bun",
    "run",
    "test:latency-startup",
  ]);
  assert.deepEqual(verificationSteps(["architecture/model.c4"]).at(-1).command, ["bun", "run", "arch:validate"]);
  assert.deepEqual(verificationSteps(["docker/nginx.conf"]).at(-1).command, ["./scripts/smoke-images.sh"]);
  assert.deepEqual(verificationSteps(["rust/core/src/lib.rs"]).at(-1).command, [
    "bash",
    "-c",
    'cd rust && C=$(command -v cargo || echo "$HOME/.config/agora/orchestrator/cargo.sh") && "$C" fmt --all -- --check && "$C" clippy --workspace --all-targets --locked -- -D warnings && "$C" test --workspace --locked',
  ]);
});

// fails if: upstream-only paths leak in, or branch/local paths (including rename sources) are lost
test("changed files include the branch diff and every local change", async (t) => {
  const { changedFiles } = await import("./verify-changed.mjs");
  assert.equal(typeof changedFiles, "function");
  const root = execFileSync("bash", ["-c", "mktemp -d"], { encoding: "utf8" }).trim();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  git("init", "-q");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  writeFileSync(join(root, "unstaged.md"), "base");
  writeFileSync(join(root, "deleted.md"), "base");
  writeFileSync(join(root, "branch-source.md"), "committed rename content");
  writeFileSync(join(root, "local-source.md"), "local rename content");
  git("add", "unstaged.md", "deleted.md", "branch-source.md", "local-source.md");
  git("commit", "-qm", "chore: create fixture");
  git("update-ref", "refs/remotes/origin/development", "HEAD");
  git("checkout", "-qb", "feature");
  writeFileSync(join(root, "committed.md"), "branch");
  writeFileSync(join(root, "branch-only.md"), "branch");
  git("mv", "branch-source.md", "branch-target.md");
  git("add", "committed.md", "branch-only.md");
  git("commit", "-qm", "chore: change fixture");
  git("checkout", "-qb", "upstream", "refs/remotes/origin/development");
  writeFileSync(join(root, "upstream-only.md"), "upstream");
  git("add", "upstream-only.md");
  git("commit", "-qm", "chore: advance upstream fixture");
  git("update-ref", "refs/remotes/origin/development", "HEAD");
  git("checkout", "feature");
  git("mv", "local-source.md", "local-target.md");
  writeFileSync(join(root, "committed.md"), "local");
  writeFileSync(join(root, "unstaged.md"), "local");
  writeFileSync(join(root, "staged.md"), "local");
  git("add", "staged.md");
  rmSync(join(root, "deleted.md"));
  writeFileSync(join(root, "new file.md"), "local");
  assert.deepEqual(changedFiles(root), [
    "branch-only.md",
    "branch-source.md",
    "branch-target.md",
    "committed.md",
    "deleted.md",
    "local-source.md",
    "local-target.md",
    "new file.md",
    "staged.md",
    "unstaged.md",
  ]);
});

// fails if: a failed command is accepted or prevents subsequent checks from running
test("verification reports every step and fails when any command fails", async () => {
  const { runSteps } = await import("./verify-changed.mjs");
  assert.equal(typeof runSteps, "function");
  const result = runSteps([
    { name: "broken", command: [process.execPath, "-e", "process.exit(3)"] },
    { name: "later", command: [process.execPath, "-e", "process.exit(0)"] },
    { name: "missing", command: ["/nonexistent/agora-command"] },
  ]);
  assert.equal(result.ok, false);
  assert.match(result.lines[0], /^FAIL broken \(\d+s\)$/);
  assert.match(result.lines[1], /^ok {3}later \(\d+s\)$/);
  assert.match(result.lines[2], /^FAIL missing \(\d+s\)$/);
  const success = runSteps([{ name: "pass", command: [process.execPath, "-e", "process.exit(0)"] }]);
  assert.equal(success.ok, true);
  assert.match(success.lines[0], /^ok {3}pass \(\d+s\)$/);
});

// fails if: the documented command is detached from the executable
test("verify:changed invokes the repository script", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.scripts["verify:changed"], "node scripts/verify-changed.mjs");
});

// fails if: the CLI ignores its plan, omits the summary, or exits successfully after a failure
test("the CLI prints the final result and propagates failure without running real suites", (t) => {
  const root = execFileSync("bash", ["-c", "mktemp -d"], { encoding: "utf8" }).trim();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync("mkdir", ["-p", join(root, "scripts"), join(root, "apps"), join(root, "packages")]);
  for (const file of ["verify-changed.mjs", "verify.mjs", "run-steps.mjs"]) {
    writeFileSync(join(root, "scripts", file), readFileSync(new URL(`./${file}`, import.meta.url)));
  }
  writeFileSync(
    join(root, "bun"),
    `#!/usr/bin/env node
    if (process.argv[3] === 'lint') process.exit(Number(process.env.STATIC_EXIT));
    `,
    { mode: 0o755 },
  );
  const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  git("init", "-qb", "development");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  git("add", "scripts/verify-changed.mjs");
  git("commit", "-qm", "chore: create fixture");
  git("remote", "add", "origin", root);
  for (const [exit, expected] of [
    [1, "FAIL"],
    [0, "OK"],
  ]) {
    const result = spawnSync(process.execPath, [join(root, "scripts/verify-changed.mjs")], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, PATH: `${root}:${process.env.PATH}`, STATIC_EXIT: String(exit) },
    });
    assert.equal(result.status, exit, result.stderr);
    assert.match(result.stdout, new RegExp(`QUICK_VERIFY_${expected}\\b`));
    assert.match(result.stdout, /ok {3}typecheck/);
  }
});
