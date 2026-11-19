import assert from "node:assert/strict";
import { globSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { e2eShards, specsOf } from "./e2e-shards.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));

// fails if: the slowest specs pile up on one shard while another waits, which is what splitting by test count did
test("specs are spread by measured duration, the slowest first, each to the lightest shard", () => {
  const durations = { "a.spec.ts": 250, "b.spec.ts": 110, "c.spec.ts": 90, "d.spec.ts": 70, "e.spec.ts": 60 };
  assert.deepEqual(e2eShards(Object.keys(durations), durations, 3), [
    ["a.spec.ts"],
    ["b.spec.ts", "e.spec.ts"],
    ["c.spec.ts", "d.spec.ts"],
  ]);
});

// fails if: a spec with no measure yet is left out of every shard, a journey that then never runs
test("a spec with no measure still runs, counted as the slowest measured one", () => {
  const shards = e2eShards(["a.spec.ts", "b.spec.ts", "new.spec.ts"], { "a.spec.ts": 10, "b.spec.ts": 2 }, 2);
  assert.deepEqual(shards, [["a.spec.ts", "b.spec.ts"], ["new.spec.ts"]]);
});

// fails if: a shard with no spec reaches Playwright, which with no file runs every journey instead of none
test("more shards than specs is refused", () => {
  assert.throws(() => e2eShards(["a.spec.ts"], {}, 2), /2 shards for 1 spec/);
});

// fails if: a spec of e2e/ is in no shard or in two, so a journey is skipped or run twice
test("the shards of the repository cover every spec exactly once", () => {
  const specs = globSync("**/*.spec.ts", { cwd: `${root}e2e` }).sort();
  const shards = specsOf(root, 4);
  assert.equal(shards.length, 4);
  for (const shard of shards) assert.ok(shard.length > 0);
  assert.deepEqual(shards.flat().sort(), specs);
});

// fails if: a journey lands on a shard without the one whose data it uses, on a stack of its own that never ran it
test("a spec and its prerequisite share a shard, the pair weighed as one", () => {
  const durations = { "a.spec.ts": 100, "lib.spec.ts": 60, "perm.spec.ts": 50, "d.spec.ts": 90 };
  const shards = e2eShards(Object.keys(durations), durations, 2, { "perm.spec.ts": ["lib.spec.ts"] });
  assert.deepEqual(shards, [
    ["lib.spec.ts", "perm.spec.ts"],
    ["a.spec.ts", "d.spec.ts"],
  ]);
});

// fails if: the permissions journey runs without the Connections the Library journey creates (#839)
test("the permissions journey runs on the shard of the Library journey", () => {
  const shard = specsOf(root, 4).find((each) => each.includes("permissoes-e-gate.spec.ts"));
  assert.ok(shard.includes("library-na-room.spec.ts"));
});

// fails if: a spec in a folder under e2e/, which Playwright finds, is left out of every shard
test("specs in folders under e2e/ are found too", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "e2e-shards-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "e2e/inner"), { recursive: true });
  writeFileSync(join(dir, "e2e/durations.json"), "{}");
  writeFileSync(join(dir, "e2e/top.spec.ts"), "");
  writeFileSync(join(dir, "e2e/inner/deep.spec.ts"), "");
  assert.deepEqual(specsOf(dir, 2, {}).flat().sort(), ["inner/deep.spec.ts", "top.spec.ts"]);
});
