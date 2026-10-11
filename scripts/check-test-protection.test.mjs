import assert from "node:assert/strict";
import { test } from "node:test";
import {
  countTests,
  DISABLING_MODIFIERS,
  findWeakenedTests,
  isTestFile,
  justification,
  readJustification,
} from "./check-test-protection.mjs";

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
  for (const path of [
    "apps/api/src/config.unit.test.ts",
    "apps/web/src/App.test.tsx",
    "scripts/check-node.test.mjs",
    "apps/web/e2e/room.spec.ts",
  ]) {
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

// fails if: a test switched off with .todo, .skipIf, .runIf, .skip or .fails still counts as a test case
test("a test case turned off by a modifier counts as removed", () => {
  for (const modifier of DISABLING_MODIFIERS) {
    const after = before.replace('it("accepts a name"', `it.${modifier}("accepts a name"`);
    assert.deepEqual(
      findWeakenedTests([{ path: "src/a.test.ts", before, after }]),
      ["src/a.test.ts: test cases went from 3 to 2."],
      modifier,
    );
  }
  const conditional = before.replace('it("accepts a name"', 'it.skipIf(true)("accepts a name"');
  assert.equal(countTests(conditional).cases, 2);
  const chained = before.replace('it("accepts a name"', 'it.concurrent.todo("accepts a name"');
  assert.equal(countTests(chained).cases, 2);
});

// fails if: deleting a Playwright spec passes
test("a deleted .spec.ts file is reported", () => {
  const [change] = [{ path: "e2e/a.spec.ts", before, after: undefined }].filter(({ path }) => isTestFile(path));
  assert.deepEqual(findWeakenedTests([change]), ["e2e/a.spec.ts: test file deleted."]);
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

test("the justification line needs a reason of at least three words that are not filler", () => {
  assert.equal(
    justification("## O que mudou\n\nTestes alterados: a rota de exemplo saiu.\n"),
    "a rota de exemplo saiu.",
  );
  assert.equal(justification("testes alterados:   rota de exemplo removida"), "rota de exemplo removida");
  for (const body of [
    "Testes alterados:",
    "Testes alterados: -",
    "Testes alterados: <motivo>",
    "Testes alterados: ajuste necessário",
    "Testes alterados: porque sim",
    "Testes alterados: rota removida",
    "Os testes alterados: foram vários nesta entrega",
    "",
    null,
  ]) {
    assert.equal(justification(body), undefined, String(body));
  }
});

test("the justification line may be a list item", () => {
  for (const marker of ["- ", "* ", "+ ", "  - "]) {
    assert.equal(justification(`${marker}Testes alterados: a rota de exemplo saiu`), "a rota de exemplo saiu", marker);
  }
});

// fails if: a justification the founder cannot see on the pull request page is accepted
test("a justification inside an HTML comment does not count", () => {
  const reason = "Testes alterados: invisível na página do pull request";
  assert.equal(justification(`<!-- ${reason} -->`), undefined);
  assert.equal(justification(`<!--\n${reason}\n-->`), undefined);
  assert.equal(justification(`<!--\ncomentário\n\n- ${reason}\n\nmais texto\n-->\n`), undefined);
  assert.equal(justification(`<!-- comentário nunca fechado\n${reason}\n`), undefined);
  assert.equal(
    justification(`<!-- modelo -->\n${reason}\n<!-- outro -->`),
    "invisível na página do pull request",
    "a visible line between two comments counts",
  );
});

test("a refused justification line says why", () => {
  assert.match(
    readJustification("Testes alterados:").problem,
    /^The "Testes alterados:" line has no reason after it\.$/,
  );
  assert.match(readJustification("- Testes alterados: ajuste").problem, /says too little \("ajuste"\)/);
  assert.deepEqual(readJustification("nothing here"), { problem: undefined });
});
