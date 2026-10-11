import assert from "node:assert/strict";
import { test } from "node:test";
import { findBadCommits, subjectProblem, TYPES } from "./check-commits.mjs";

test("conventional type, optional scope and imperative subject pass", () => {
  for (const header of [
    "feat: add the Room list",
    "fix(api): reject an empty Room name",
    "chore!: drop Node 22",
    "docs: explain the commit format in ADR-0015",
    "ci: run clippy when a crate exists",
    "test: cover the 404 for a Room in another workspace",
    "refactor: move the policy checks into the policy module",
  ]) {
    assert.equal(subjectProblem(header), undefined, header);
  }
  for (const type of TYPES) assert.equal(subjectProblem(`${type}: do something`), undefined, type);
});

// fails if: a commit without a conventional type passes
test("a missing or unknown type is reported with the list of types", () => {
  for (const header of [
    "add the Room list",
    "feature: add the Room list",
    "feat:add",
    "Feat: add",
    "feat(API): add",
    "feat: ",
  ]) {
    assert.match(subjectProblem(header), /must be "<type>: <subject>", with type one of feat, fix, docs/, header);
  }
});

// fails if: the form of the subject is not checked
test("a final period, a capitalized first word and a non-imperative verb are reported", () => {
  assert.match(subjectProblem("fix: reject an empty Room name."), /must not end with a period/);
  assert.match(subjectProblem("fix: Reject an empty Room name"), /lowercase verb in the imperative/);
  for (const verb of ["added", "adds", "adding", "fixed", "fixes", "updated", "removes", "changing", "uses"]) {
    assert.match(subjectProblem(`chore: ${verb} the thing`), /must use the imperative/, verb);
  }
  assert.match(subjectProblem("fix:  double space"), /extra spaces/);
});

// fails if: undoing a merge needs the commit to be reworded by hand
test("the subject git revert and the GitHub Revert button write is accepted", () => {
  for (const header of [
    'Revert "docs: point ADR-0015 to the pull request it came from"',
    'Revert "Merge pull request #39 from try-agora-ai/spike/8-opentelemetry-com-hono"',
    'Revert "Revert "feat: add the Room list""',
    'Reapply "feat: add the Room list"',
    "revert: drop the Room list",
  ]) {
    assert.equal(subjectProblem(header), undefined, header);
  }
  for (const header of ['Revert ""', "Revert the Room list", 'revert "feat: add the Room list"', 'Reverted "x"']) {
    assert.match(subjectProblem(header), /must be "<type>: <subject>"/, header);
  }
});

test("words that only look like a past tense are not rejected", () => {
  for (const header of [
    "fix: address the review",
    "chore: embed the font",
    "docs: need a title",
    "fix: use the catalog",
  ]) {
    assert.equal(subjectProblem(header), undefined, header);
  }
});

test("an acronym or a name at the start of the subject is accepted", () => {
  assert.equal(subjectProblem("docs: ADR-0015 lists every check"), undefined);
});

test("findBadCommits names the commit by its short sha and quotes the subject", () => {
  const problems = findBadCommits([
    { sha: "0123456789abcdef", subject: "feat: add the Room list" },
    { sha: "fedcba9876543210", subject: "ajusta o lint" },
  ]);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /^commit fedcba9 "ajusta o lint" must be "<type>: <subject>"/);
});
