import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  findBuiltSql,
  findDisabledTests,
  findHeadingReadsAtOnce,
  findSilentCatches,
  findWebClassAssertions,
  isChecked,
} from "./check-code-patterns.mjs";

// fails if: a web test can lock Tailwind classes through a matcher or a DOM class read
test("web class assertions are reported with their line and a behavioral alternative", () => {
  const cases = [
    'expect(node).toHaveClass("p-2");',
    "expect(node).not.toHaveClass(fill);",
    'expect(node.className).toContain("bg-muted");',
    'expect(node.classList.contains("sr-only")).toBe(true);',
    'expect(node.getAttribute("class")).toBe("p-2");',
    'expect(node).toHaveAttribute(\n "class", "p-2");',
    'expect(node["className"]).toBe("p-2");',
    'expect(node).not["toHaveClass"]("p-2");',
    'expect(node.querySelector(".bg-muted")).toBeVisible();',
    'expect(node.querySelectorAll("[class~=bg-muted]")).toHaveLength(1);',
    'expect(node.getElementsByClassName("p-2")).toHaveLength(1);',
    'expect(node.closest("div.p-2")).toBeVisible();',
    'expect(node.matches(".p-2")).toBe(true);',
  ];
  for (const source of cases) {
    const problems = findWebClassAssertions("apps/web/src/a.test.tsx", `const a = 1;\n${source}`);
    assert.equal(problems.length, 1, source);
    assert.match(problems[0], /^apps\/web\/src\/a.test.tsx:2: .*state attribute or accessible name/);
  }
});

// fails if: state assertions, JSX class props or examples outside web tests are mistaken for class assertions
test("web class checking leaves state, accessible names and non-test sources alone", () => {
  const source = [
    '// expect(node).toHaveClass("p-2");',
    '/* expect(node.className).toBe("p-2"); */',
    'render(<Avatar className="text-foreground" />);',
    'expect(node).toHaveAttribute("data-state", "active");',
    'expect(node).toHaveAccessibleName("Mentioned");',
    "expect(node.querySelector(\"[href='https://example.com/page']\")).toBeVisible();",
    'expect(node.querySelector("[data-state=active]")).toBeVisible();',
  ].join("\n");
  assert.deepEqual(findWebClassAssertions("apps/web/src/a.test.tsx", source), []);
  for (const path of ["apps/web/src/a.tsx", "apps/api/src/a.test.ts", "e2e/a.spec.ts"]) {
    assert.deepEqual(findWebClassAssertions(path, 'expect(node).toHaveClass("p-2");'), []);
  }
});

// fails if: the CLI stops applying the web class rule, even though the exported detector still passes its tests
test("the command rejects a web class assertion and accepts its state assertion replacement", () => {
  const dir = execFileSync("/usr/bin/mktemp", ["-d"], { encoding: "utf8" }).trim();
  try {
    mkdirSync(join(dir, "scripts"));
    mkdirSync(join(dir, "apps/web/src"), { recursive: true });
    for (const name of ["check-code-patterns.mjs", "installed-skills.mjs", "pr-context.mjs"]) {
      copyFileSync(new URL(name, import.meta.url), join(dir, "scripts", name));
    }
    execFileSync("git", ["init", "-q"], { cwd: dir });
    const fixture = join(dir, "apps/web/src/example.test.tsx");
    const run = () => spawnSync(process.execPath, ["scripts/check-code-patterns.mjs"], { cwd: dir, encoding: "utf8" });
    writeFileSync(fixture, 'expect(node).toHaveClass("p-2");\n');
    const rejected = run();
    assert.equal(rejected.status, 1, rejected.stdout + rejected.stderr);
    assert.match(rejected.stderr, /apps\/web\/src\/example.test.tsx:1: .*state attribute or accessible name/);
    writeFileSync(fixture, 'expect(node).toHaveAttribute("data-state", "active");\n');
    const accepted = run();
    assert.equal(accepted.status, 0, accepted.stderr);
    assert.match(accepted.stdout, /check:patterns:/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// fails if: comments before an assertion shift the reported line away from the actual violation
test("web class diagnostics keep line numbers after comments", () => {
  const [problem] = findWebClassAssertions(
    "apps/web/src/a.test.tsx",
    '// A long comment before the assertion\n/* another\ncomment */\nexpect(node).toHaveClass("p-2");',
  );
  assert.match(problem, /^apps\/web\/src\/a.test.tsx:4:/);
});

// fails if: a test can be turned off without .skip and nothing complains
test("every way of turning a test off without .skip is reported with the line", () => {
  const cases = [
    ['it.todo("rejects a PORT that is not a number");', "it.todo"],
    ['test.todo("later");', "test.todo"],
    ['describe.todo("later");', "describe.todo"],
    ['it.skipIf(true)("rejects", () => {});', "it.skipIf"],
    ['it.runIf(false)("rejects", () => {});', "it.runIf"],
    ['describe.skipIf(process.platform === "win32")("suite", () => {});', "describe.skipIf"],
    ['test.concurrent.todo("later");', "test.concurrent.todo"],
    ['it.fails("is broken", () => {});', "it.fails"],
    ['test.fixme("is broken", async () => {});', "test.fixme"],
    ['xit("rejects", () => {});', "xit"],
    ['xdescribe("suite", () => {});', "xdescribe"],
    ['test("rejects", { skip: true }, () => {});', '"skip" option'],
    ['test("rejects", { todo: "later" }, () => {});', '"todo" option'],
  ];
  for (const [line, named] of cases) {
    const problems = findDisabledTests("src/a.unit.test.ts", `import { it } from "vitest";\n${line}\n`);
    assert.equal(problems.length, 1, line);
    assert.ok(problems[0].startsWith("src/a.unit.test.ts:2: "), problems[0]);
    assert.ok(problems[0].includes(named), problems[0]);
  }
});

test("the message of a disabled test says what to do", () => {
  const [todo] = findDisabledTests("a.test.ts", 'it.todo("x");');
  assert.match(todo, /Write the test now, or leave it out and list the missing case/);
  const [conditional] = findDisabledTests("e2e/a.spec.ts", 'it.skipIf(ci)("x", () => {});');
  assert.match(conditional, /make the condition a requirement that fails loudly/);
});

test("tests that run, commented-out lines and files that are not tests are not reported", () => {
  const source = [
    'it("runs", () => { expect(todo.list).toEqual([]); });',
    'it.each([1, 2])("runs %s", () => {});',
    'test("runs", { timeout: 1000 }, () => {});',
    '// it.todo("commented out");',
    '/* it.skipIf(true)("x", () => {}); */',
    "const options = { skip: 0 };",
    "list.todo(); exit(1); submit.fails;",
  ].join("\n");
  assert.deepEqual(findDisabledTests("src/a.unit.test.ts", source), []);
  assert.deepEqual(findDisabledTests("src/todo.ts", 'it.todo("not a test file");'), []);
});

// fails if: an error can be swallowed by a catch that only holds a comment
test("a catch whose body is only a comment is reported with the line", () => {
  const cases = [
    "try { run(); } catch { /* ignore */ }",
    "try { run(); } catch (error) {\n  // nothing to do\n}",
    "try { run(); } catch {\n  // one\n  /* two */\n}",
    "run().catch(() => { /* ignore */ });",
    "run().catch((error) => {\n  // ignore\n});",
    "run().catch(async (_error) => { // ignore\n });",
  ];
  for (const source of cases) {
    const problems = findSilentCatches("src/a.ts", `const a = 1;\n${source}\n`);
    assert.equal(problems.length, 1, source);
    assert.match(problems[0], /^src\/a\.ts:2: this catch only holds a comment, so the error is swallowed\. Handle it/);
  }
});

test("a catch that does something, and an empty one left to Biome, are not reported", () => {
  const source = [
    "try { run(); } catch { return undefined; }",
    "try { run(); } catch (error) {\n  // ADR-0011: turn the driver error into a Result\n  return { ok: false, error };\n}",
    "try { run(); } catch {}",
    "run().catch(() => undefined);",
    "run().catch((error) => { log(error); });",
    "const noop = () => { /* on purpose */ };",
  ].join("\n");
  assert.deepEqual(findSilentCatches("src/a.ts", source), []);
});

test("experiments stay outside the catch rule, as they are outside the empty block rule", () => {
  assert.deepEqual(findSilentCatches("experiments/latency-lab/a.ts", "try { run(); } catch { /* ignore */ }"), []);
  assert.equal(findDisabledTests("experiments/latency-lab/a.test.ts", 'it.todo("x");').length, 1);
});

test("isChecked covers our source files and leaves out copied code, build output and the tests of the checks", () => {
  for (const path of ["apps/api/src/config.ts", "apps/web/src/App.test.tsx", "scripts/dev.mjs", "experiments/a/b.ts"]) {
    assert.ok(isChecked(path), path);
  }
  for (const path of [
    "apps/web/src/components/ui/button.tsx",
    "apps/api/dist/server.mjs",
    "README.md",
    "scripts/check-code-patterns.test.mjs",
    "scripts/check-test-protection.test.mjs",
  ]) {
    assert.ok(!isChecked(path), path);
  }
});

// fails if: example code inside an installed third-party skill fails our pattern check
test("isChecked leaves out the code of installed skills and keeps any other file there", () => {
  const installed = ["shadcn"];
  assert.ok(!isChecked(".agents/skills/shadcn/assets/showcase/state-matrix.tsx", installed));
  assert.ok(!isChecked(".agents/skills/shadcn/scripts/showcase-coverage.mjs", installed));
  assert.ok(isChecked(".agents/skills/ours/scripts/run.mjs", installed));
});

// fails if: a query built by concatenating or interpolating values into its SQL text gets in, so a value would reach
// the database unparameterized and the telemetry inside the query's text (#22, the founder's decision 3 on #8)
test("SQL built by concatenation or by interpolating a value is reported with the line", () => {
  const cases = [
    `await db.execute(\`select * from room where name = '\${name}'\`);`,
    'await client.query("select * from room where id = " + id);',
    "await client.query('select status from run where id = ' + runId, []);",
    `await tx.execute(sql.raw(\`select \${column} from run\`));`,
    "const where = sql.raw(filter);",
    `await pool.query(\`update run set status = \${"'done'"}\`);`,
    // The concatenation is assigned before the call, and the call only sees a name.
    'const text = "select * from run where id = " + runId;',
    "const where = 'delete from scratch where workspace_id = ' + workspaceId;",
    // The text goes in an object, which pg also takes.
    `await client.query({ text: \`select * from run where id = '\${runId}'\` });`,
    `await client.query({ name: "run", text: \`select * from run where id = '\${runId}'\`, values: [] });`,
    'await client.query({ text: "select * from run where id = " + runId });',
  ];
  for (const source of cases) {
    const problems = findBuiltSql("packages/domain/src/a.ts", `const a = 1;\n${source}\n`);
    assert.equal(problems.length, 1, source);
    assert.match(problems[0], /^packages\/domain\/src\/a\.ts:2: this SQL is built from values/, problems[0]);
  }
});

test("parameterized SQL, constant SQL and the test helpers are not reported", () => {
  const source = [
    "await db.execute(sql`select 1`);",
    `await tx.execute(sql\`select * from room where id = \${roomId}\`);`,
    'await client.query("select pg_advisory_lock($1)", [LOCK_KEY]);',
    "await client.query(statement);",
    `check("room_event_type_check", sql\`\${table.type} in \${sql.raw(EVENT_TYPES)}\`);`,
    "await client.query(`select 1`);",
    '// await client.query("select " + id);',
    // A name, not a value: a constant of the code, or an identifier escaped by the driver.
    `await client.query(\`select name, checksum from \${CONTROL_TABLE}\`);`,
    `await admin.query(\`CREATE DATABASE \${admin.escapeIdentifier(database)}\`);`,
    'await client.query({ text: "select * from run where id = $1", values: [runId] });',
    // Words that read like SQL in a text for people, not a query.
    'const hint = "Select a Room from the list, " + name;',
    'const total = "count: " + count;',
  ].join("\n");
  assert.deepEqual(findBuiltSql("packages/domain/src/a.ts", source), []);
  const helper = `await client.query(\`TRUNCATE \${tables} RESTART IDENTITY CASCADE\`);`;
  assert.deepEqual(findBuiltSql("packages/domain/src/testing/worker.ts", helper), []);
  assert.deepEqual(findBuiltSql("packages/domain/src/a.int.test.ts", helper), []);
  assert.equal(findBuiltSql("packages/domain/src/a.ts", helper).length, 1);
});

for (const source of [
  'expect(await screen.findByRole("heading")).toHaveTextContent("New");',
  'expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent("New");',
  'expect(await within(panel).findByRole("heading", { level: 2 })).toHaveTextContent("New");',
  'expect(\n  await screen.findByRole("heading", { level: 1 }),\n).toHaveTextContent("New");',
]) {
  // fails if: the race of #821 can come back: the matcher reads the old heading and does not wait
  test(`a heading read at once is refused: ${JSON.stringify(source)}`, () => {
    const problems = findHeadingReadsAtOnce("apps/web/src/a.test.tsx", `const a = 1;\n${source}`);
    assert.equal(problems.length, 1);
    const line = source.includes("\n") ? 3 : 2;
    assert.ok(problems[0].startsWith(`apps/web/src/a.test.tsx:${line}: `), problems[0]);
    assert.match(problems[0], /findByRole\("heading", \{ name/);
  });
}

for (const [path, source] of [
  ["apps/web/src/a.test.tsx", 'expect(await screen.findByRole("heading", { level: 1, name: "New" })).toBeVisible();'],
  ["apps/web/src/a.test.tsx", 'expect(await screen.findByRole("heading", { name: "New" })).toHaveTextContent("New");'],
  ["apps/web/src/a.test.tsx", 'expect(await screen.findByRole("alert")).toHaveTextContent("Refused");'],
  ["apps/web/src/a.test.tsx", 'expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Old");'],
  ["apps/web/src/a.test.tsx", '// expect(await screen.findByRole("heading")).toHaveTextContent("New");'],
  ["apps/web/src/a.tsx", 'expect(await screen.findByRole("heading")).toHaveTextContent("New");'],
]) {
  // fails if: the check refuses what waits for the new text, a role that only appears with the answer, or plain text
  test(`not a heading read at once: ${path}: ${source}`, () => {
    assert.deepEqual(findHeadingReadsAtOnce(path, source), []);
  });
}
