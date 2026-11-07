import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, watch, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { cleanRun, lineRanges, mutationPlan, resultCode } from "./mutation-changed.mjs";
import { readReceipt } from "./mutation-receipt.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const script = join(root, "scripts/mutation-changed.mjs");
// `test:scripts` runs under the CI lock; the fixtures' runs below must not leave receipts in the real state (#971).
delete process.env.AGORA_CI_LOCKED;
function fixture(t) {
  const dir = execFileSync("mktemp", ["-d"], { encoding: "utf8" }).trim();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  const write = (path, text) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  git("init", "-q");
  write(".gitignore", "node_modules/\n");
  git("add", ".gitignore");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "commit", "-qm", "chore: initialize fixture");
  symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
  write("package.json", '{"name":"mutation-fixture","type":"module"}');
  write("apps/demo/package.json", '{"name":"demo","type":"module"}');
  write("apps/demo/vitest.config.ts", 'export default {test:{include:["src/**/*.test.ts"]}};');
  return { dir, git, write };
}

function stopGroup(pid) {
  try {
    process.kill(-pid, "SIGKILL");
  } catch (error) {
    // A failing implementation must not leak workers; the group is normally already gone.
    if (error.code !== "ESRCH") throw error;
  }
}

function assertClean(dir) {
  assert.deepEqual(
    readdirSync(join(dir, "apps/demo"))
      .filter((file) => file !== "node_modules")
      .sort(),
    ["package.json", "src", "vitest.config.ts"],
  );
  assert.deepEqual(
    readdirSync(dir).filter((file) => file.startsWith(".mutation-")),
    [],
  );
}

// fails if: deleted lines or context are mutated, or an omitted hunk count loses a changed line
test("mutation ranges contain only the new side of nonempty hunks", () => {
  assert.deepEqual(lineRanges("@@ -1 +2,2 @@\n+x\n+y\n@@ -9 +10 @@\n+z\n@@ -20,2 +21,0 @@"), ["2-3", "10-10"]);
});

// fails if: interruption returns before its workers stop and the instrumented source is restored, or a signal that
// arrives again while the CLI cleans up kills it before the cleanup ends (#769)
test("SIGTERM restores the source and cleans up before the CLI exits, however often it arrives", async (t) => {
  const { dir, write } = fixture(t);
  const source = "export const rule = (n: number) => n >= 3;\n";
  const testSource =
    'import {it,expect} from "vitest"; import {rule} from "./rule.ts"; it("checks",()=>expect(rule(3)).toBe(true));';
  const path = join(dir, "apps/demo/src/rule.ts");
  write("apps/demo/src/rule.ts", source);
  write("apps/demo/src/rule.test.ts", testSource);
  const child = spawn(process.execPath, [script, "--base", "HEAD"], { cwd: dir, detached: true, stdio: "ignore" });
  // Once the source is instrumented, SIGTERM; and again as the CLI writes the source back, before the rest of its
  // cleanup, as a supervisor or a person who presses Ctrl-C twice does.
  let signalled = false;
  let again = false;
  const watcher = watch(join(dir, "apps/demo"), { recursive: true }, () => {
    const ready = readdirSync(join(dir, "apps/demo")).some((file) => file.startsWith("stryker-setup-"));
    const instrumented = readFileSync(path, "utf8") !== source;
    if (!signalled && ready && instrumented) {
      signalled = true;
      child.kill("SIGTERM");
    } else if (signalled && !again && !instrumented) {
      again = true;
      child.kill("SIGTERM");
    }
  });
  try {
    const [code, signal] = await once(child, "exit");
    assert.equal(again, true);
    // Ended by SIGTERM, as a shell sees it (143) either way: handled, or, once the CLI has exited its code and Node
    // has let go of its handlers, by the signal itself. The cleanup below is what the handlers guarantee.
    assert.ok(code === 143 || (code === null && signal === "SIGTERM"), `exit ${code} ${signal}`);
    assert.equal(readFileSync(path, "utf8"), source);
    assert.equal(readFileSync(join(dir, "apps/demo/src/rule.test.ts"), "utf8"), testSource);
    assertClean(dir);
  } finally {
    watcher.close();
    stopGroup(child.pid);
  }
});

// fails if: the real runner never mutates the diff, hides an uncovered rule, or leaves instrumentation behind
test("the CLI kills a covered condition and rejects an uncovered rule", (t) => {
  const { dir, write, git } = fixture(t);
  write(
    "apps/demo/src/old.test.ts",
    'import {it} from "vitest"; import {writeFileSync} from "node:fs"; import {rule} from "./rule.ts"; it("old test",()=>{rule(3);writeFileSync("unselected-marker","ran");});',
  );
  git("add", "apps/demo/src/old.test.ts");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "commit", "-qm", "chore: add existing test");
  const source = "export function rule(n: number) {\n  if (n >= 3) return true;\n  return false;\n}\n";
  write("apps/demo/src/rule.ts", source);
  write(
    "apps/demo/src/rule.test.ts",
    'import {describe,it,expect,vi} from "vitest"; import {rule} from "./rule.ts"; describe("rule",()=>{it("checks the boundary",()=>{expect(rule(2)).toBe(false);expect(rule(3)).toBe(true);});it("changes TZ in a fork",()=>{vi.stubEnv("TZ","UTC");expect(new Date("2026-10-29T00:00:00Z").getHours()).toBe(0);vi.stubEnv("TZ","America/Sao_Paulo");expect(new Date("2026-10-29T00:00:00Z").getHours()).toBe(21);});});',
  );
  const run = () => spawnSync(process.execPath, [script, "--base", "HEAD"], { cwd: dir, encoding: "utf8" });
  const covered = run();
  assert.equal(covered.status, 0, covered.stdout + covered.stderr);
  assert.match(covered.stdout, /Killed apps\/demo\/src\/rule.ts:2/);
  assert.equal(readFileSync(join(dir, "apps/demo/src/rule.ts"), "utf8"), source);
  const uncovered = `${source}export const uncovered = (n: number) => n > 8;\n`;
  write("apps/demo/src/rule.ts", uncovered);
  const missing = run();
  assert.equal(missing.status, 1, missing.stdout + missing.stderr);
  assert.match(missing.stdout, /NoCoverage apps\/demo\/src\/rule.ts:5/);
  assert.equal(readFileSync(join(dir, "apps/demo/src/rule.ts"), "utf8"), uncovered);
  assertClean(dir);
});

// fails if: detected timeouts fail the gate, or an uncovered, surviving or invalid mutant turns it green
test("only detected mutants produce success", () => {
  assert.equal(resultCode([{ status: "Killed" }]), 0);
  assert.equal(resultCode([{ status: "Killed" }, { status: "Timeout" }]), 0);
  assert.equal(resultCode([{ status: "Killed" }, { status: "Survived" }]), 1);
  assert.equal(resultCode([{ status: "Timeout" }, { status: "NoCoverage" }]), 1);
  assert.equal(resultCode([{ status: "NoCoverage" }]), 1);
  for (const status of ["RuntimeError", "CompileError", "Ignored", "Pending"]) {
    assert.equal(resultCode([{ status }]), 2);
  }
});

// fails if: an Ignored mutant passes on anything but the audit's word for that very result, or a refused mark is outvoted
test("an ignored mutant succeeds only when the audit justifies it and refuses nothing", () => {
  const ignored = { status: "Ignored" };
  assert.equal(resultCode([ignored], { justified: new Set([ignored]), refused: [] }), 0);
  assert.equal(resultCode([ignored], { justified: new Set(), refused: [] }), 2);
  assert.equal(resultCode([{ status: "Ignored" }], { justified: new Set([ignored]), refused: [] }), 2);
  assert.equal(resultCode([{ status: "Killed" }], { justified: new Set(), refused: ["dead mark"] }), 2);
  assert.equal(resultCode([ignored, { status: "Survived" }], { justified: new Set([ignored]), refused: [] }), 1);
  for (const status of ["RuntimeError", "CompileError", "Pending"]) {
    assert.equal(resultCode([ignored, { status }], { justified: new Set([ignored]), refused: [] }), 2);
  }
});

const REASON = "at a == b both branches return the same number";
const MAX_TEST =
  'import {it,expect} from "vitest"; import {max} from "./rule.ts"; it("takes the larger",()=>{expect(max(1,2)).toBe(2);expect(max(2,1)).toBe(2);});';
const maxSource = (above, below = "") =>
  `export function max(a: number, b: number) {\n${above}  return a < b ? b : a;\n${below}}\n`;
const runCli = (dir) => spawnSync(process.execPath, [script, "--base", "HEAD"], { cwd: dir, encoding: "utf8" });
const commitAll = (git) => {
  git("add", "apps");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "commit", "-qm", "chore: add rule");
};

// fails if: the accepted form stops being enough, the review cannot see what the mark hides, or the run leaves traces
test("the CLI accepts a justified next-line mark and lists each mutant it hides", (t) => {
  const { dir, write } = fixture(t);
  const source = maxSource(`  // Stryker disable next-line EqualityOperator: ${REASON}\n`);
  write("apps/demo/src/rule.ts", source);
  write("apps/demo/src/rule.test.ts", MAX_TEST);
  const result = runCli(dir);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(
    result.stdout.includes(`mutation: exception apps/demo/src/rule.ts:3 EqualityOperator "a <= b": ${REASON}\n`),
    result.stdout,
  );
  assert.ok(
    result.stdout.includes(`mutation: exception apps/demo/src/rule.ts:3 EqualityOperator "a >= b": ${REASON}\n`),
    result.stdout,
  );
  assert.equal(readFileSync(join(dir, "apps/demo/src/rule.ts"), "utf8"), source);
  assertClean(dir);
});

// fails if: two marks stacked above one line, each naming its own mutator, are read as a mark without its code
test("the CLI accepts one mark per mutator stacked above the same line", (t) => {
  const { dir, write } = fixture(t);
  write(
    "apps/demo/src/rule.ts",
    maxSource(
      `  // Stryker disable next-line EqualityOperator: ${REASON}\n  // Stryker disable next-line ConditionalExpression: covered by the caller\n`,
    ),
  );
  write(
    "apps/demo/src/rule.test.ts",
    'import {it,expect} from "vitest"; import {max} from "./rule.ts"; it("takes the larger",()=>{expect(max(2,1)).toBe(2);});',
  );
  const result = runCli(dir);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /mutation: exception apps\/demo\/src\/rule\.ts:4 EqualityOperator "a <= b": at a == b/);
  assert.match(result.stdout, /mutation: exception apps\/demo\/src\/rule\.ts:4 ConditionalExpression "true": covered/);
});

// fails if: a mark on one mutator also lets the other mutators of its line survive
test("a mark leaves the other mutators of its line to fail the gate", (t) => {
  const { dir, write } = fixture(t);
  write("apps/demo/src/rule.ts", maxSource(`  // Stryker disable next-line EqualityOperator: ${REASON}\n`));
  write(
    "apps/demo/src/rule.test.ts",
    'import {it,expect} from "vitest"; import {max} from "./rule.ts"; it("takes the larger",()=>{expect(max(2,1)).toBe(2);});',
  );
  const result = runCli(dir);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /Survived apps\/demo\/src\/rule\.ts:3 ConditionalExpression/);
  assert.match(result.stdout, /mutation: exception apps\/demo\/src\/rule\.ts:3 EqualityOperator/);
});

// fails if: any other form of the comment turns a mutant Ignored and the gate green (ADR-0075, #883)
for (const [name, above, below] of [
  ["every mutator", `  // Stryker disable next-line all: ${REASON}\n`],
  ["every mutator, in capitals", `  // Stryker disable next-line ALL: ${REASON}\n`],
  ["a list of mutators", `  // Stryker disable next-line EqualityOperator,ConditionalExpression: ${REASON}\n`],
  ["no reason", "  // Stryker disable next-line EqualityOperator\n"],
  ["an empty reason", "  // Stryker disable next-line EqualityOperator:  \n"],
  ["the rest of the file", `  // Stryker disable EqualityOperator: ${REASON}\n`],
  ["a region", `  // Stryker disable EqualityOperator: ${REASON}\n`, "  // Stryker restore EqualityOperator\n"],
  ["a restore and no disable", "  // Stryker restore EqualityOperator\n"],
  ["no space before the reason", `  // Stryker disable next-line EqualityOperator:${REASON}\n`],
  ["a block comment", `  /* Stryker disable next-line EqualityOperator: ${REASON} */\n`],
  ["the end of a code line", `  const unused = 1; // Stryker disable next-line EqualityOperator: ${REASON}\n`],
]) {
  test(`the CLI refuses a mark with ${name}`, (t) => {
    const { dir, write } = fixture(t);
    const source = maxSource(above, below);
    write("apps/demo/src/rule.ts", source);
    write("apps/demo/src/rule.test.ts", MAX_TEST);
    const result = runCli(dir);
    assert.equal(result.status, 2, result.stdout + result.stderr);
    assert.match(result.stderr, /mutation: refused exception apps\/demo\/src\/rule\.ts:2 /);
    assert.equal(readFileSync(join(dir, "apps/demo/src/rule.ts"), "utf8"), source);
    assertClean(dir);
  });
}

// fails if: a mark passes with another spelling of the mutator, which Stryker still applies, compared in lower case
test("the CLI refuses a mark whose mutator is not spelled as the mutant's", (t) => {
  const { dir, write } = fixture(t);
  write("apps/demo/src/rule.ts", maxSource(`  // Stryker disable next-line equalityoperator: ${REASON}\n`));
  write("apps/demo/src/rule.test.ts", MAX_TEST);
  const result = runCli(dir);
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(
    result.stderr,
    /mutation: refused exception apps\/demo\/src\/rule\.ts:3 EqualityOperator ignored without an accepted mark/,
  );
});

// fails if: a mark that hides nothing stays in the source, where it would silently cover whatever is written below it
test("the CLI refuses a mark without a mutant", (t) => {
  const { dir, write } = fixture(t);
  write(
    "apps/demo/src/rule.ts",
    "// Stryker disable next-line StringLiteral: there is no string on the line below\nexport const rule = (n: number) => n >= 3;\n",
  );
  write(
    "apps/demo/src/rule.test.ts",
    'import {it,expect} from "vitest"; import {rule} from "./rule.ts"; it("checks the boundary",()=>{expect(rule(2)).toBe(false);expect(rule(3)).toBe(true);});',
  );
  const result = runCli(dir);
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(
    result.stderr,
    /mutation: refused exception apps\/demo\/src\/rule\.ts:1 no StringLiteral mutant on line 2/,
  );
  assert.doesNotMatch(result.stdout, /mutation: exception/);
});

// fails if: a mark is accepted away from the line it names, though Stryker still applies it across the blank line
test("the CLI refuses a mark that is not right above its code", (t) => {
  const { dir, write } = fixture(t);
  write("apps/demo/src/rule.ts", maxSource(`  // Stryker disable next-line EqualityOperator: ${REASON}\n\n`));
  write("apps/demo/src/rule.test.ts", MAX_TEST);
  const result = runCli(dir);
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stderr, /mutation: refused exception apps\/demo\/src\/rule\.ts:4 EqualityOperator ignored/);
});

// fails if: a mark added above code the diff did not touch escapes the gate, or its mutants are never seen
test("a mark added above unchanged code is judged on the mutants of that code", (t) => {
  const { dir, git, write } = fixture(t);
  write("apps/demo/src/rule.ts", maxSource(""));
  write("apps/demo/src/rule.test.ts", MAX_TEST);
  commitAll(git);
  write("apps/demo/src/rule.ts", maxSource(`  // Stryker disable next-line EqualityOperator: ${REASON}\n`));
  const result = runCli(dir);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(result.stdout.includes("mutation: target apps/demo/src/rule.ts:3-3\n"), result.stdout);
  assert.match(result.stdout, /mutation: exception apps\/demo\/src\/rule\.ts:3 EqualityOperator/);
});

// fails if: a valid mark the diff did not reach is called dead only because this run did not mutate its code
test("a valid mark outside the diff is left alone", (t) => {
  const { dir, git, write } = fixture(t);
  const source = maxSource(`  // Stryker disable next-line EqualityOperator: ${REASON}\n`);
  write("apps/demo/src/rule.ts", source);
  write("apps/demo/src/rule.test.ts", MAX_TEST);
  commitAll(git);
  write("apps/demo/src/rule.ts", `${source}export const limit = 3;\n`);
  const result = runCli(dir);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.doesNotMatch(result.stdout, /mutation: exception/);
});

// fails if: a second mark on the same mutator and line stays, though Stryker keeps one reason and the other is dead
test("the CLI refuses two marks on the same mutator of a line", (t) => {
  const { dir, write } = fixture(t);
  write(
    "apps/demo/src/rule.ts",
    maxSource(
      `  // Stryker disable next-line EqualityOperator: an older reason\n  // Stryker disable next-line EqualityOperator: ${REASON}\n`,
    ),
  );
  write("apps/demo/src/rule.test.ts", MAX_TEST);
  const result = runCli(dir);
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(
    result.stderr,
    /mutation: refused exception apps\/demo\/src\/rule\.ts:2 no EqualityOperator mutant on line 4/,
  );
});

// fails if: a forbidden mark outside the diff keeps hiding mutants of the lines the diff changes
test("a forbidden mark outside the diff is refused when the diff touches its file", (t) => {
  const { dir, git, write } = fixture(t);
  write("apps/demo/src/rule.ts", `// Stryker disable all\n${maxSource("")}`);
  write("apps/demo/src/rule.test.ts", MAX_TEST);
  commitAll(git);
  write("apps/demo/src/rule.ts", `// Stryker disable all\n${maxSource("").replace("a < b", "b > a")}`);
  const result = runCli(dir);
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stderr, /mutation: refused exception apps\/demo\/src\/rule\.ts:1 /);
});

// fails if: a tested loop is rejected because its infinite-loop mutants time out
test("the CLI accepts a covered loop with killed and timed-out mutants", (t) => {
  const { dir, write } = fixture(t);
  const source =
    "export function sum(values: number[]) { let total = 0; for (let i = 0; i < values.length; i++) total += values[i] as number; return total; }\n";
  write("apps/demo/src/rule.ts", source);
  write(
    "apps/demo/src/rule.test.ts",
    'import {it,expect} from "vitest"; import {sum} from "./rule.ts"; it("sums",()=>{expect(sum([])).toBe(0);expect(sum([1,2,3])).toBe(6);});',
  );
  const result = spawnSync(process.execPath, [script, "--base", "HEAD"], { cwd: dir, encoding: "utf8" });
  assert.match(result.stdout, /Killed apps\/demo\/src\/rule.ts:1/);
  assert.match(result.stdout, /Timeout apps\/demo\/src\/rule.ts:1/);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(readFileSync(join(dir, "apps/demo/src/rule.ts"), "utf8"), source);
  assertClean(dir);
});

// fails if: --timeout-ms extends the global ceiling instead of only shortening it
test("the CLI reports the capped effective time budget", (t) => {
  const { dir } = fixture(t);
  for (const [args, expected] of [
    [[], "600000"],
    [["--timeout-ms", "600001"], "600000"],
    [["--timeout-ms", "1000"], "1000"],
  ]) {
    const result = spawnSync(process.execPath, [script, "--base", "HEAD", ...args], { cwd: dir, encoding: "utf8" });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.ok(result.stdout.includes(`mutation: time budget ${expected} ms\n`), result.stdout);
  }
});

// fails if: the command ignores its time budget or overwrites a setup file owned by another execution
test("the CLI fails closed on a deadline and on an existing runner setup", (t) => {
  const { dir, write } = fixture(t);
  write("apps/demo/src/rule.ts", "export const rule = true;\n");
  write(
    "apps/demo/src/rule.test.ts",
    'import {it,expect} from "vitest"; import {rule} from "./rule.ts"; it("holds",async()=>{expect(rule).toBe(true);await new Promise(()=>{});});',
  );
  const run = (...args) =>
    spawnSync(process.execPath, [script, "--base", "HEAD", ...args], { cwd: dir, encoding: "utf8" });
  const started = performance.now();
  const expired = run("--timeout-ms", "1");
  assert.ok(performance.now() - started < 4_000, "the supervisor must not wait for Vitest's test timeout");
  assert.equal(expired.status, 2, expired.stdout + expired.stderr);
  assert.match(expired.stderr, /mutation: time budget exceeded/);
  write("apps/demo/stryker-setup-0.js", "another execution\n");
  const occupied = run();
  assert.equal(occupied.status, 2, occupied.stdout + occupied.stderr);
  assert.match(occupied.stderr, /mutation: existing runner setup/);
  assert.equal(readFileSync(join(dir, "apps/demo/stryker-setup-0.js"), "utf8"), "another execution\n");
});

// fails if: the runner's empty dry run is mistaken for zero surviving mutants
test("a source with no collected tests cannot pass", (t) => {
  const { dir, write } = fixture(t);
  write("apps/demo/src/rule.ts", "export const rule = true;\n");
  const result = spawnSync(process.execPath, [script, "--base", "HEAD"], { cwd: dir, encoding: "utf8" });
  assert.notEqual(result.status, 0);
  assert.match(result.stdout + result.stderr, /No tests/);
  assert.match(result.stdout, /apps\/demo\/src\/rule.ts:1-1/);
  assert.equal(readFileSync(join(dir, "apps/demo/src/rule.ts"), "utf8"), "export const rule = true;\n");
});

// fails if: committed, staged, local or untracked source is missed, or tests/generated/deleted files enter the plan
test("the plan includes changed source lines and declares changed tests", (t) => {
  const { dir, git, write } = fixture(t);
  write("apps/demo/src/rule.ts", "export const rule = 1;\nexport const old = 2;\n");
  write("apps/demo/src/deleted.ts", "export const deleted = true;\n");
  git("add", "apps/demo/src/rule.ts", "apps/demo/src/deleted.ts");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "commit", "-qm", "chore: add rule");
  git("checkout", "-qb", "upstream");
  write("apps/demo/src/rule.ts", "export const rule = 1;\nexport const old = 7;\n");
  git("add", "apps/demo/src/rule.ts");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "commit", "-qm", "chore: update upstream");
  const base = git("rev-parse", "HEAD").trim();
  git("checkout", "-q", "-");
  write("packages/demo/src/committed.ts", "export const committed = true;\n");
  git("add", "packages/demo/src/committed.ts");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "commit", "-qm", "chore: change rule");
  write("apps/demo/src/staged.ts", "export const staged = true;\n");
  git("add", "apps/demo/src/staged.ts");
  rmSync(join(dir, "apps/demo/src/deleted.ts"));
  write("apps/demo/src/rule.ts", "export const rule = 3;\nexport const old = 2;\n");
  write("apps/demo/src/new rule.ts", "export const added = true;\n");
  write("apps/demo/src/rule.test.ts", "test source\n");
  write("apps/demo/src/types.d.ts", "declaration\n");
  write("apps/demo/src/core.generated.ts", "generated\n");
  write("apps/demo/src/testing/helper.ts", "test support\n");
  write("apps/demo/src/testing/helper.test.ts", "test of the test support\n");
  // Same name, outside the folder of test support: production code, and stays in the plan.
  write("apps/demo/src/lib/testing/kept.ts", "export const kept = 1;\n");
  write("rust/rule.ts", "outside workspaces\n");
  assert.deepEqual(mutationPlan(dir, base), [
    {
      directory: "apps/demo",
      mutate: ["src/lib/testing/kept.ts:1-1", "src/new rule.ts:1-1", "src/rule.ts:1-1", "src/staged.ts:1-1"],
      tests: ["src/rule.test.ts", "src/testing/helper.test.ts"],
    },
    { directory: "packages/demo", mutate: ["src/committed.ts:1-1"], tests: [] },
  ]);
});

// fails if: the nightly run's file-by-file plan mutates another file, drops the package's changed tests, or keeps a
// package with nothing left to mutate (#1013, ADR-0114)
test("--only narrows the plan to one source file, with its package's changed tests", (t) => {
  const { dir, git, write } = fixture(t);
  const base = git("rev-parse", "HEAD").trim();
  write("apps/demo/src/rule.ts", "export const rule = 3;\n");
  write("apps/demo/src/other.ts", "export const other = 4;\n");
  write("apps/demo/src/rule.test.ts", "test source\n");
  write("packages/demo/src/elsewhere.ts", "export const elsewhere = true;\n");
  assert.deepEqual(mutationPlan(dir, base, "apps/demo/src/rule.ts"), [
    { directory: "apps/demo", mutate: ["src/rule.ts:1-1"], tests: ["src/rule.test.ts"] },
  ]);
  assert.deepEqual(mutationPlan(dir, base, "apps/demo/src/rule.test.ts"), []);
  assert.deepEqual(mutationPlan(dir, base, "apps/demo/src/missing.ts"), []);
  assert.equal(mutationPlan(dir, base).length, 2);
});

// fails if: a plan whose initial test run takes longer than Stryker's limit cannot be given more time, the time given
// is not used, or the timeout is reported without the tests and the argument that would give them more (#782)
test("--dry-run-timeout-minutes gives the initial test run its time, and a run past it says how to give more", (t) => {
  const { dir, write } = fixture(t);
  const source = "export const rule = (n: number) => n >= 3;\n";
  write("apps/demo/src/rule.ts", source);
  // About 3 s before its assertions: past 0.02 min (1.2 s), within 1 min.
  write(
    "apps/demo/src/rule.test.ts",
    'import {it,expect} from "vitest"; import {rule} from "./rule.ts"; it("checks the boundary",async()=>{await new Promise((r)=>setTimeout(r,3000));expect(rule(2)).toBe(false);expect(rule(3)).toBe(true);},10_000);',
  );
  const run = (...args) =>
    spawnSync(process.execPath, [script, "--base", "HEAD", ...args], { cwd: dir, encoding: "utf8" });

  const short = run("--dry-run-timeout-minutes", "0.02");
  assert.equal(short.status, 2, short.stdout + short.stderr);
  assert.match(
    short.stderr,
    /mutation: the initial test run of apps\/demo \(tests: src\/rule\.test\.ts\) did not end in 0\.02 min; give it more with --dry-run-timeout-minutes <minutes>/,
  );
  assert.equal(readFileSync(join(dir, "apps/demo/src/rule.ts"), "utf8"), source);
  assertClean(dir);

  const enough = run("--dry-run-timeout-minutes", "1");
  assert.equal(enough.status, 0, enough.stdout + enough.stderr);
  assert.match(enough.stdout, /Killed apps\/demo\/src\/rule.ts:1/);
  assert.equal(readFileSync(join(dir, "apps/demo/src/rule.ts"), "utf8"), source);
  assertClean(dir);
});

// fails if: a limit that is not a number of minutes above 0 reaches Stryker instead of being refused
test("--dry-run-timeout-minutes refuses anything but minutes above 0", (t) => {
  const { dir, write } = fixture(t);
  write("apps/demo/src/rule.ts", "export const rule = true;\n");
  for (const value of ["0", "-1", "soon"]) {
    const result = spawnSync(process.execPath, [script, "--base", "HEAD", "--dry-run-timeout-minutes", value], {
      cwd: dir,
      encoding: "utf8",
    });
    assert.equal(result.status, 2, result.stdout + result.stderr);
    assert.match(result.stderr, /mutation: --dry-run-timeout-minutes takes a number of minutes above 0/);
    assert.equal(readFileSync(join(dir, "apps/demo/src/rule.ts"), "utf8"), "export const rule = true;\n");
  }
});

/** A run under the CI lock, with the state in a directory of the test's own. */
function lockedRun(t, dir, ...args) {
  const state = execFileSync("mktemp", ["-d"], { encoding: "utf8" }).trim();
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const env = { ...process.env, AGORA_CI_LOCKED: "1", XDG_STATE_HOME: state };
  const result = spawnSync(process.execPath, [script, "--base", "HEAD", ...args], { cwd: dir, encoding: "utf8", env });
  return { result, env };
}

// fails if: a run under the lock leaves no receipt, a receipt names another commit or base, or calls a dirty tree clean
test("a run under the lock leaves a receipt of its commit, tree, base and exit", (t) => {
  const dir = execFileSync("mktemp", ["-d"], { encoding: "utf8" }).trim();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q");
  writeFileSync(join(dir, "README.md"), "fixture\n");
  git("add", "README.md");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "commit", "-qm", "chore: initialize fixture");
  const head = git("rev-parse", "HEAD");

  const clean = lockedRun(t, dir);
  assert.equal(clean.result.status, 0, clean.result.stdout + clean.result.stderr);
  const receipt = readReceipt(head, clean.env);
  assert.deepEqual(
    { ...receipt, startedAt: undefined, finishedAt: undefined },
    { sha: head, clean: true, base: head, exit: 0, counts: {}, startedAt: undefined, finishedAt: undefined },
  );
  assert.ok(receipt.startedAt <= receipt.finishedAt, JSON.stringify(receipt));

  writeFileSync(join(dir, "notes.txt"), "not committed\n");
  const dirty = lockedRun(t, dir);
  assert.equal(dirty.result.status, 0);
  assert.equal(readReceipt(head, dirty.env).clean, false);

  const state = execFileSync("mktemp", ["-d"], { encoding: "utf8" }).trim();
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const unlocked = spawnSync(process.execPath, [script, "--base", "HEAD"], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, XDG_STATE_HOME: state },
  });
  assert.equal(unlocked.status, 0);
  assert.equal(existsSync(join(state, "agora")), false, "only a run under the lock leaves a receipt");
});

// fails if: the receipt's exit or counts are not the run's, or a red run leaves the green receipt of the same commit
test("the receipt carries the run's exit and the count of each result", (t) => {
  const { dir, write, git } = fixture(t);
  const source = "export function rule(n: number) {\n  if (n >= 3) return true;\n  return false;\n}\n";
  write("apps/demo/src/rule.ts", source);
  write(
    "apps/demo/src/rule.test.ts",
    'import {it,expect} from "vitest"; import {rule} from "./rule.ts"; it("checks the boundary",()=>{expect(rule(2)).toBe(false);expect(rule(3)).toBe(true);});',
  );
  const head = git("rev-parse", "HEAD").trim();
  const green = lockedRun(t, dir);
  assert.equal(green.result.status, 0, green.result.stdout + green.result.stderr);
  assert.equal(green.result.stdout.match(/^Killed /gm).length, 7, green.result.stdout);
  assert.deepEqual(readReceipt(head, green.env).counts, { Killed: 7 });
  assert.equal(readReceipt(head, green.env).exit, 0);

  write("apps/demo/src/rule.ts", `${source}export const uncovered = (n: number) => n > 8;\n`);
  const red = spawnSync(process.execPath, [script, "--base", "HEAD"], { cwd: dir, encoding: "utf8", env: green.env });
  assert.equal(red.status, 1, red.stdout + red.stderr);
  const after = readReceipt(head, green.env);
  assert.equal(after.exit, 1);
  assert.equal(after.counts.NoCoverage, 4, JSON.stringify(after));
  assert.equal(after.counts.Killed, 7, JSON.stringify(after));
});

// fails if: a receipt calls clean a run whose tree was dirty at either end, or that a commit made during the run moved
test("a run is clean only if the tree was clean and on the same commit at both ends", () => {
  const at = (sha, clean) => ({ sha, clean });
  assert.equal(cleanRun(at("a1", true), at("a1", true)), true);
  assert.equal(cleanRun(at("a1", false), at("a1", true)), false, "dirty at the start, then discarded or stashed");
  assert.equal(cleanRun(at("a1", true), at("b2", true)), false, "a commit made during the run");
  assert.equal(cleanRun(at("a1", true), at("a1", false)), false, "dirty at the end");
});
