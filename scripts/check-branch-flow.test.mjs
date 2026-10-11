import assert from "node:assert/strict";
import { test } from "node:test";
import { branchFlowProblem } from "./check-branch-flow.mjs";

test("short branches into development pass, whatever the prefix", () => {
  for (const headRef of [
    "feat/12-room-list",
    "fix/30-empty-name",
    "chore/padroes-de-codigo",
    "docs/adr-0016",
    "spike/8-opentelemetry",
    "hotfix/55-login",
    "dependabot/npm_and_yarn/zod-4.6.6",
  ]) {
    assert.equal(branchFlowProblem({ baseRef: "development", headRef }), undefined, headRef);
  }
});

test("main receives development and hotfix branches", () => {
  assert.equal(branchFlowProblem({ baseRef: "main", headRef: "development" }), undefined);
  assert.equal(branchFlowProblem({ baseRef: "main", headRef: "hotfix/55-login" }), undefined);
});

// fails if: a feature branch can be merged straight into main
test("any other branch into main is refused, with what to do", () => {
  for (const headRef of [
    "feat/12-room-list",
    "fix/30-empty-name",
    "chore/x",
    "hotfix",
    "hotfix/",
    "hotfixes/1",
    "main",
  ]) {
    const problem = branchFlowProblem({ baseRef: "main", headRef });
    assert.match(problem, /^"main" only receives "development" \(a promotion\) or a "hotfix\/\*" branch/, headRef);
    assert.match(problem, /Open it against "development"/, headRef);
    assert.ok(problem.includes(`"${headRef}"`), headRef);
  }
});

test("a fork branch that happens to be called development is not a promotion", () => {
  assert.match(
    branchFlowProblem({ baseRef: "main", headRef: "development", sameRepository: false }),
    /"main" only receives "development"/,
  );
  assert.equal(branchFlowProblem({ baseRef: "development", headRef: "main", sameRepository: false }), undefined);
});

// fails if: main can be merged back into development
test("main into development is refused, with what to do", () => {
  const problem = branchFlowProblem({ baseRef: "development", headRef: "main" });
  assert.match(problem, /^"main" is never merged back into "development"/);
  assert.match(problem, /git switch -c fix\/<issue>-<slug> origin\/development/);
});

test("a pull request into any other branch is refused", () => {
  const problem = branchFlowProblem({ baseRef: "feat/12-room-list", headRef: "feat/13-room-detail" });
  assert.match(problem, /^Pull requests land on "development"/);
  assert.ok(problem.includes('"feat/12-room-list"'));
});
