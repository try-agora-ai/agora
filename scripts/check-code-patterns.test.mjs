import assert from "node:assert/strict";
import { test } from "node:test";
import { findBuiltSql, findDisabledTests, findSilentCatches, isChecked } from "./check-code-patterns.mjs";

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
  assert.deepEqual(findSilentCatches("experiments/otel/src/a.ts", "try { run(); } catch { /* ignore */ }"), []);
  assert.equal(findDisabledTests("experiments/otel/src/a.test.ts", 'it.todo("x");').length, 1);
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
