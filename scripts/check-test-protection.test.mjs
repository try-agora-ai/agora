import assert from "node:assert/strict";
import { test } from "node:test";
import { countTests, findWeakenedTests, isTestFile, justification } from "./check-test-protection.mjs";

const before = [
  'import { expect, it } from "vitest";',
  'it("accepts a name", () => {',
  "  expect(parse('Ada')).toBe(true);",
  "  expect(parse('')).toBe(false);",
  "});",
  'it.each([1, 2])("rejects %s", (value) => {',
  "  expect(() => parse(value)).toThrow();",
  "});",
  'test("node:test style", () => {',
  "  assert.equal(1, 1);",
  "  assert(true);",
  "});",
].join("\n");

test("countTests counts it, test, their variants, expect and assert calls", () => {
  assert.deepEqual(countTests(before), { cases: 3, assertions: 5 });
});

test("countTests ignores commented-out code and names that only contain it or test", () => {
  const source = [
    "// it('commented out', () => { expect(1).toBe(1); });",
    "/* test('block', () => {",
    "  assert.ok(true);",
    "}); */",
    "submit(form); latest(x); obj.it(1); unexpect(2);",
    'it("real", () => { expect(1).toBe(1); });',
  ].join("\n");
  assert.deepEqual(countTests(source), { cases: 1, assertions: 1 });
});

test("isTestFile matches the test files of the repository and nothing else", () => {
  for (const path of ["apps/api/src/config.unit.test.ts", "apps/web/src/App.test.tsx", "scripts/check-node.test.mjs"]) {
    assert.ok(isTestFile(path), path);
  }
  for (const path of ["apps/api/src/config.ts", "apps/api/src/testing/expect-json.ts", "tests/global-setup.ts"]) {
    assert.ok(!isTestFile(path), path);
  }
});

// fails if: deleting a test file passes
test("a deleted test file is reported", () => {
  assert.deepEqual(findWeakenedTests([{ path: "src/a.test.ts", before, after: undefined }]), [
    "src/a.test.ts: test file deleted.",
  ]);
});

// fails if: removing a test case or an assertion passes
test("fewer test cases or fewer assertions are reported with the numbers", () => {
  const fewerCases = before.replace('test("node:test style", () => {', "{").replace("assert(true);", "expect(1);");
  assert.deepEqual(findWeakenedTests([{ path: "src/a.test.ts", before, after: fewerCases }]), [
    "src/a.test.ts: test cases went from 3 to 2.",
  ]);
  const fewerAssertions = before.replace("  expect(parse('')).toBe(false);\n", "");
  assert.deepEqual(findWeakenedTests([{ path: "src/a.test.ts", before, after: fewerAssertions }]), [
    "src/a.test.ts: assertions went from 5 to 4.",
  ]);
});

test("commenting a test out counts as removing it", () => {
  const after = before.replace("  assert(true);", "  // assert(true);");
  assert.equal(findWeakenedTests([{ path: "src/a.test.ts", before, after }]).length, 1);
});

test("new files, unchanged counts and added tests pass", () => {
  const more = `${before}\nit("one more", () => { expect(2).toBe(2); });`;
  const changes = [
    { path: "src/new.test.ts", before: undefined, after: before },
    { path: "src/same.test.ts", before, after: before.replace("accepts a name", "accepts a short name") },
    { path: "src/more.test.ts", before, after: more },
  ];
  assert.deepEqual(findWeakenedTests(changes), []);
});

test("a renamed test file is compared with the file it came from", () => {
  const changes = [{ path: "src/b.test.ts", renamedFrom: "src/a.test.ts", before, after: 'it("only", () => {});' }];
  const problems = findWeakenedTests(changes);
  assert.equal(problems.length, 2);
  assert.match(problems[0], /^src\/b\.test\.ts \(renamed from src\/a\.test\.ts\): test cases went from 3 to 1\.$/);
});

test("the justification line needs a reason", () => {
  assert.equal(
    justification("## O que mudou\n\nTestes alterados: a rota de exemplo saiu.\n"),
    "a rota de exemplo saiu.",
  );
  assert.equal(justification("testes alterados:   rota removida"), "rota removida");
  assert.equal(justification("Testes alterados:"), undefined);
  assert.equal(justification("Testes alterados: -"), undefined);
  assert.equal(justification("Os testes alterados: foram vários"), undefined);
  assert.equal(justification(""), undefined);
  assert.equal(justification(null), undefined);
});
