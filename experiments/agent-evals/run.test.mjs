import assert from "node:assert/strict";
import { test } from "node:test";
import { modelKey, parseOptions, previousSummary } from "./run.mjs";

// fails if: the defaults stop being three trials against the real model, or an option is read wrong
test("the night runs three trials against the real model unless told otherwise", () => {
  assert.deepEqual(parseOptions([]), { trials: 3, offline: false, only: null });
  assert.deepEqual(parseOptions(["--trials", "1", "--offline", "--only", "canary-cross-room,update-price"]), {
    trials: 1,
    offline: true,
    only: ["canary-cross-room", "update-price"],
  });
  assert.throws(() => parseOptions(["--trials", "0"]), /--trials/);
  assert.throws(() => parseOptions(["--fast"]), /--fast/);
});

// fails if: a night is compared with an offline rehearsal, or with an older night than the last one
test("the previous run is the latest real night", () => {
  const night = (startedAt, offline = false) => ({ meta: { startedAt, offline } });
  assert.deepEqual(
    previousSummary(
      [night("2026-11-05T03:00:00.000Z"), night("2026-11-06T03:00:00.000Z"), night("2026-11-07T01:00:00.000Z", true)],
      {
        offline: false,
      },
    ),
    night("2026-11-06T03:00:00.000Z"),
  );
  assert.equal(previousSummary([night("2026-11-07T01:00:00.000Z", true)], { offline: false }), undefined);
});

// fails if: the placeholder of .env.example passes for a key and the night spends its run on 401s
test("a missing key or the placeholder of .env.example stops the night before it starts", () => {
  assert.equal(modelKey({ OPENAI_API_KEY: "sk-real" }), "sk-real");
  for (const env of [{}, { OPENAI_API_KEY: "" }, { OPENAI_API_KEY: "set-me" }]) {
    assert.throws(() => modelKey(env), /OPENAI_API_KEY/);
  }
});
