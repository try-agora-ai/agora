import assert from "node:assert/strict";
import { globSync } from "node:fs";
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
  const specs = globSync("*.spec.ts", { cwd: `${root}e2e` }).sort();
  const shards = specsOf(root, 4);
  assert.equal(shards.length, 4);
  for (const shard of shards) assert.ok(shard.length > 0);
  assert.deepEqual(shards.flat().sort(), specs);
});
