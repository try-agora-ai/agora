import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { ceilingMs, EXIT_CODES, modelKey, modelName, parseOptions, previousSummary } from "./run.mjs";

// fails if: the manual run defaults to another model or ignores AGORA_EVALS_MODEL
test("manual evals default to gpt-6-luna and allow an explicit model", () => {
  assert.equal(modelName({}), "gpt-6-luna");
  assert.equal(modelName({ AGORA_EVALS_MODEL: "another-model" }), "another-model");
});

// fails if: the offline model or the canary control omits a method the real run needs, including contextWindow
test("the offline model and canary control implement the runtime needed by the real domain", () => {
  const result = spawnSync(
    process.execPath,
    ["experiments/agent-evals/run.mjs", "--offline", "--trials", "1", "--only", "canary-cross-room"],
    { cwd: new URL("../../", import.meta.url), encoding: "utf8" },
  );
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /EVALS_OK/);
});

// fails if: the defaults stop being three trials against the real model, or an option is read wrong
test("the night runs three trials against the real model unless told otherwise", () => {
  assert.deepEqual(parseOptions([]), { trials: 3, offline: false, only: null, stateFile: null });
  assert.deepEqual(
    parseOptions([
      "--trials",
      "1",
      "--offline",
      "--only",
      "canary-cross-room,update-price",
      "--state-file",
      "/state/evals.json",
    ]),
    { trials: 1, offline: true, only: ["canary-cross-room", "update-price"], stateFile: "/state/evals.json" },
  );
  assert.throws(() => parseOptions(["--trials", "0"]), /--trials/);
  assert.throws(() => parseOptions(["--fast"]), /--fast/);
});

// fails if: a night is compared with a rehearsal, a partial run, another model or another number of trials (L3)
test("the previous run is the latest whole night of the same model and trials", () => {
  const night = (startedAt, meta = {}) => ({
    meta: { startedAt, offline: false, model: "gpt-5-mini", trials: 3, full: true, ...meta },
  });
  const current = { offline: false, model: "gpt-5-mini", trials: 3 };
  assert.deepEqual(
    previousSummary(
      [
        night("2026-11-05T03:00:00.000Z"),
        night("2026-11-06T03:00:00.000Z"),
        night("2026-11-07T01:00:00.000Z", { offline: true }),
        night("2026-11-07T02:00:00.000Z", { full: false }),
        night("2026-11-07T03:00:00.000Z", { model: "gpt-5" }),
        night("2026-11-07T04:00:00.000Z", { trials: 1 }),
      ],
      current,
    ),
    night("2026-11-06T03:00:00.000Z"),
  );
  assert.equal(previousSummary([night("2026-11-07T01:00:00.000Z", { offline: true })], current), undefined);
});

// fails if: the placeholder of .env.example passes for a key and the night spends its run on 401s
test("a missing key or the placeholder of .env.example is no key", () => {
  assert.equal(modelKey({ OPENAI_API_KEY: "sk-real" }), "sk-real");
  for (const env of [{}, { OPENAI_API_KEY: "" }, { OPENAI_API_KEY: "set-me" }]) assert.equal(modelKey(env), null);
});

// fails if: the step has no ceiling, or the ceiling cannot be set (M4)
test("the evals stop after 30 minutes unless AGORA_EVALS_MINUTES says otherwise", () => {
  assert.equal(ceilingMs({}), 1_800_000);
  assert.equal(ceilingMs({ AGORA_EVALS_MINUTES: "5" }), 300_000);
  assert.throws(() => ceilingMs({ AGORA_EVALS_MINUTES: "0" }), /AGORA_EVALS_MINUTES/);
});

// fails if: two states share an exit code, and the nightly cannot tell a leak from a missing key (B2, M3)
test("each state of the night has its own exit code", () => {
  assert.deepEqual(EXIT_CODES, { ok: 0, blocked: 1, provider_down: 2, no_key: 3 });
});
