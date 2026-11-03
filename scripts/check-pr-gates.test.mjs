import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { closedIssues, gateProblems, issueProblem, reviewProblem, sensitivePaths } from "./check-pr-gates.mjs";

const PLAN = "## Plano\n**Arquivos:** a\n**Ordem:** b\n**Riscos:** c\n**Prova:** d\n";
const issue = (size, ...comments) => ({
  body: `**Épico:** #1 · **Área:** x · **Modo:** afk · **Tamanho:** ${size}\n`,
  comments: comments.map((body) => ({ body })),
});

for (const size of ["M", "G"]) {
  // fails if: a medium or large issue reaches a pull request with no plan written before the code
  test(`an issue of size ${size} without a plan is refused`, () => {
    assert.match(issueProblem(817, issue(size)), /#817 is size .* has no plan/);
    assert.match(issueProblem(817, issue(size, "just a note")), /no plan/);
  });

  test(`an issue of size ${size} with a plan passes`, () => {
    assert.equal(issueProblem(817, issue(size, "a note", PLAN)), undefined);
  });
}

for (const missing of ["Arquivos", "Ordem", "Riscos", "Prova"]) {
  // fails if: any comment with the word "plano" counts, whatever it leaves out
  test(`a plan without ${missing} is not a plan`, () => {
    const partial = PLAN.split("\n")
      .filter((line) => !line.includes(missing))
      .join("\n");
    assert.match(issueProblem(817, issue("M", partial)), /no plan/);
  });
}

test("a comment that lists the words without being a plan does not count", () => {
  // fails if: a discussion that mentions files, order, risks and proof passes as the plan
  assert.match(
    issueProblem(817, issue("M", "Sem plano ainda: arquivos, ordem, riscos e prova ficam para depois.")),
    /no plan/,
  );
});

test("a small issue needs no plan", () => {
  // fails if: a small change is held up by a step that is only asked of medium and large ones
  assert.equal(issueProblem(820, issue("P")), undefined);
});

test("an issue with no size is read as small, and an epic has none", () => {
  // fails if: an older issue without the size line cannot be closed by any pull request
  assert.equal(issueProblem(1, { body: "no size line", comments: [] }), undefined);
});

test("an issue that could not be read is refused, since the plan was not confirmed", () => {
  // fails if: GitHub being down turns the gate off
  assert.match(issueProblem(817, undefined), /could not read issue #817/);
});

test("reads every issue the description closes, and none when there is no issue", () => {
  // fails if: the second `Closes` of a pull request escapes the check
  assert.deepEqual(closedIssues("text\nCloses #821\nFixes: #590.\n"), [821, 590]);
  assert.deepEqual(closedIssues("Sem issue associada: conserto da development\n"), []);
  assert.deepEqual(closedIssues("<!-- Closes #9 -->\nSem issue associada: x y z\n"), []);
  assert.deepEqual(closedIssues("closes try-agora-ai/agora#7\n"), [7]);
  assert.deepEqual(closedIssues("<!--\nCloses #9\n-->\nSem issue associada: x y z\n"), []);
});

const SENSITIVE = [
  "packages/domain/src/modules/policy/can-post.ts",
  "packages/domain/src/modules/identity/session.ts",
  "packages/domain/src/adapters/better-auth/index.ts",
  "packages/domain/migrations/0100_x.sql",
  "apps/connectors/migrations/0001_x.sql",
  "rust/crates/core/migrations/0001_x.sql",
  "rust/crates/credentials/src/lib.rs",
  "packages/domain/src/modules/rooms/rooms.repo.ts",
  "packages/domain/src/schema.ts",
  "apps/connectors/src/db/schema.ts",
  "apps/api/src/routes/connection-credentials.routes.ts",
  "scripts/agent-hooks/guard.mjs",
];
for (const path of SENSITIVE) {
  // fails if: a diff on permission, data or credentials reaches the merge with no independent review
  test(`sensitive: ${path}`, () => {
    assert.deepEqual(sensitivePaths([path]), [path]);
  });
}

for (const path of [
  "apps/web/src/components/agora/room-view.tsx",
  "packages/domain/src/modules/rooms/append-event.ts",
  "packages/contracts/src/rooms.ts",
  "docs/adr/0003-drizzle-e-migrations-sql.md",
  "docs/migrations.md",
  "apps/web/src/lib/schema-of-the-form.ts",
  "e2e/room-viva.spec.ts",
]) {
  // fails if: an ordinary change has to wait for a review the rule does not ask of it
  test(`not sensitive: ${path}`, () => {
    assert.deepEqual(sensitivePaths([path]), []);
  });
}

const body = (review) => `## Revisão independente\n\n${review}\n\n## Outra\n\nVERDICT: APPROVE\n\nCloses #1\n`;
const TOUCHED = ["packages/domain/src/modules/policy/a.ts"];

test("a sensitive diff without a review is refused, and the refusal names the paths", () => {
  // fails if: the empty section of the template passes as a review
  assert.match(reviewProblem(body("<!-- Preenchida pelo revisor. -->"), TOUCHED), /policy\/a\.ts/);
  assert.match(reviewProblem(body("revisado, tudo certo"), TOUCHED), /VERDICT: APPROVE/);
});

test("a review that blocked does not count", () => {
  // fails if: any verdict passes, and a blocked pull request merges
  assert.ok(reviewProblem(body("achados\n\nVERDICT: BLOCK"), TOUCHED));
});

test("a verdict in a comment or in another section does not count", () => {
  // fails if: what the reader of the page cannot see counts as a review, or another section stands in for this one
  assert.ok(reviewProblem(body("<!-- VERDICT: APPROVE -->"), TOUCHED));
  assert.ok(reviewProblem(body("<!--\nVERDICT: APPROVE\n-->"), TOUCHED));
  assert.ok(reviewProblem(body(""), TOUCHED));
});

test("the last verdict is the one that counts, after a second round", () => {
  // fails if: a review that blocked and then approved stays refused, or the reverse passes
  assert.equal(reviewProblem(body("Rodada 1\nVERDICT: BLOCK\nRodada 2\nVERDICT: APPROVE"), TOUCHED), undefined);
  assert.ok(reviewProblem(body("Rodada 1\nVERDICT: APPROVE\nRodada 2\nVERDICT: BLOCK"), TOUCHED));
});

test("an approved review passes, and a diff that is not sensitive needs none", () => {
  assert.equal(reviewProblem(body("achados: nenhum\n\nVERDICT: APPROVE"), TOUCHED), undefined);
  assert.equal(reviewProblem(body(""), ["docs/README.md"]), undefined);
});

const gates = (over) =>
  gateProblems({
    body: body(""),
    files: TOUCHED,
    readIssue: () => issue("P"),
    beforeReview: false,
    isPromotion: false,
    ...over,
  });

test("--before-review waives the review of a sensitive diff, and so does a promotion, but neither the plan", () => {
  // fails if: the author's run cannot pass before a review exists, or the CI's run, without the flag, does not ask for it
  assert.equal(gates().length, 1);
  assert.deepEqual(gates({ beforeReview: true }), []);
  assert.deepEqual(gates({ isPromotion: true }), []);
  const noPlan = { body: "Closes #1\n", readIssue: () => issue("M") };
  assert.equal(gates({ ...noPlan, beforeReview: true }).length, 1);
  assert.equal(gates({ ...noPlan, isPromotion: true }).length, 1);
});

const SCRIPT = fileURLToPath(new URL("./check-pr-gates.mjs", import.meta.url));

/** The whole script, with a `gh` on PATH that answers one fixed issue: GitHub is the third party here. */
function run(description, issueAnswer, ...flags) {
  const folder = mkdtempSync(join(tmpdir(), "pr-gates-"));
  writeFileSync(join(folder, "gh"), `#!/bin/sh\ncat <<'JSON'\n${JSON.stringify(issueAnswer)}\nJSON\n`);
  chmodSync(join(folder, "gh"), 0o755);
  writeFileSync(join(folder, "body.md"), description);
  return spawnSync(process.execPath, [SCRIPT, join(folder, "body.md"), "--base", "HEAD", ...flags], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${folder}${delimiter}${process.env.PATH}` },
  });
}

test("the script exits 1 on an issue with no plan, and 0 once it has one", () => {
  // fails if: the wiring lets a problem through, whatever the functions above say
  const refused = run("Closes #1\n", issue("M"));
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /^check:pr-gates: issue #1 is size M/);
  assert.equal(run("Closes #1\n", issue("M", PLAN)).status, 0);
});

test("--before-review does not turn the plan gate off", () => {
  // fails if: the flag the author uses before the review also skips the plan
  assert.equal(run("Closes #1\n", issue("G"), "--before-review").status, 1);
});
