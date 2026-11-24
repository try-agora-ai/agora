import { expect, it } from "vitest";
import { createAgentRuntime } from "./agent-runtime.ts";
import { loadConfig } from "./config.ts";

const required = {
  API_DATABASE_URL: "postgres://user:pass@db.internal:5432/agora_api",
  REDIS_URL: "redis://cache.internal:6379",
  OPENAI_API_KEY: "sk-test",
};

// fails if: the worker starts with a model it calls on its own (memory, Output Checker, a call's judge or notes) that
// it cannot price, so those calls would go unpriced (#1313)
it.each([
  ["MEMORY_MAINTENANCE_MODEL", { MEMORY_MAINTENANCE_MODEL: "gpt-unpriced" }],
  ["OUTPUT_CHECKER_MODEL", { OUTPUT_CHECKER_MODEL: "gpt-unpriced" }],
  ["CALL_JUDGE_MODEL", { CALLS: "on", CALL_JUDGE_MODEL: "gpt-unpriced" }],
  ["CALL_NOTES_MODEL", { CALLS: "on", CALL_NOTES_MODEL: "gpt-unpriced" }],
])("refuses to start when %s has no price", (_name, env) => {
  expect(() => createAgentRuntime(loadConfig({ ...required, ...env }))).toThrow(
    "No price in model-prices.ts for: gpt-unpriced",
  );
});

it("starts with the default models", () => {
  expect(() => createAgentRuntime(loadConfig({ ...required, CALLS: "on" }))).not.toThrow();
});
