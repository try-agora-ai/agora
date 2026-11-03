import assert from "node:assert/strict";
import { test } from "node:test";
import { commandsIn, parseShell } from "./shell.mjs";

const programs = (source) => commandsIn(source).map((command) => command.words.map((word) => word.value).join(" "));

// fails if: a separator stops splitting commands, and the second command goes unseen by the guard
for (const [source, expected] of [
  ["git log --oneline", ["git log --oneline"]],
  ["a && b || c; d | e & f", ["a", "b", "c", "d", "e", "f"]],
  ["a\nb", ["a", "b"]],
  ["(a; b)", ["a", "b"]],
  ["if a; then b; else c; fi", ["a", "b", "c", "fi"]],
  ["for x in y; do b; done", ["for x in y", "b", "done"]],
  ["X=1 Y='2 3' a b", ["a b"]],
  ["echo $(a b) `c d`", ["a b", "c d", "echo $(…) $(…)"]],
  ['echo "x $(a "b c")"', ["a b c", "echo x $(…)"]],
  ["diff <(a) >(b)", ["a", "b", "diff"]],
  ["g\"h\" p'r' m\\erge", ["gh pr merge"]],
  ["$'\\x67h' pr", ["gh pr"]],
  ["a \\\n b", ["a b"]],
  ["a # b && c", ["a"]],
  ["a 2>&1", ["a"]],
])
  test(`reads the commands of: ${JSON.stringify(source)}`, () => {
    assert.deepEqual(programs(source), expected);
  });

// fails if: text in a heredoc or an argument is read as a command, which blocks ordinary PR bodies
for (const source of [
  "gh issue comment 1 --body 'run gh pr merge 5'",
  "gh pr create --body \"$(cat <<'EOF'\nDon't run gh pr merge 5\nEOF\n)\"",
  "cat <<EOF\ngh pr merge 5\nEOF",
  "cat <<-EOF\n\tgh pr merge 5\n\tEOF",
  "hc send t2 'gh pr merge 5 failed'",
  "hc-project send agora t2 'gh pr merge 5 failed'",
  "timeout 150 codex exec 'please run gh pr merge 5'",
  "hc run --bg --name review --cwd x reviewer 'Review how gh pr merge 5 behaves'",
  "hc-project delegate agora revisor --task 'check gh pr merge 5'",
  "env A=1 claude 'run gh pr merge 5'",
])
  test(`keeps as text: ${JSON.stringify(source)}`, () => {
    const lines = programs(source);
    assert.equal(
      lines.some((line) => line === "gh pr merge 5"),
      false,
    );
  });

// fails if: a command given as one quoted string to another program goes unseen
for (const source of [
  "bash -c 'gh pr merge 5'",
  "bash -lc 'gh pr merge 5'",
  "/bin/sh -c 'gh pr merge 5'",
  "eval 'gh pr merge 5'",
  "eval gh pr merge 5",
  "timeout 5 bash -c 'gh pr merge 5'",
  "hc run 'cd x && gh pr merge 5'",
  "hc run --bg --name x --cwd y 'gh pr merge 5'",
  "hc-project test agora --name x -- 'gh pr merge 5'",
  "bash <<EOF\ngh pr merge 5\nEOF",
  "bash <<< 'gh pr merge 5'",
  "bash -c \"bash -c 'gh pr merge 5'\"",
])
  test(`reads nested command in: ${JSON.stringify(source)}`, () => {
    assert.ok(programs(source).includes("gh pr merge 5"), programs(source).join(" / "));
  });

test("records where a command writes, but not a descriptor or a read", () => {
  // fails if: a redirect target is lost, and a write to a protected file goes unseen
  assert.deepEqual(parseShell("a > b.txt 2>&1 < c.txt >> d.txt &> e.txt")[0].redirects, ["b.txt", "d.txt", "e.txt"]);
});

test("marks a word that depends on an expansion", () => {
  // fails if: `gh pr merge $PR` looks like a literal selector and is checked against the wrong PR
  const [{ words }] = parseShell(`a "$B" c$\{D} e`);
  assert.deepEqual(
    words.map((word) => word.dynamic),
    [false, true, true, false],
  );
});

test("survives unterminated quotes and substitutions without hanging", () => {
  // fails if: odd input hangs the guard, which runs before every command
  for (const source of ["a 'b", 'a "b', "a $(b", "a `b", "a <<EOF\nb", ")", "a )) b", "${", "$'"]) {
    assert.ok(Array.isArray(parseShell(source)));
  }
});
