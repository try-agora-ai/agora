import { expect, it } from "vitest";
import { createAgentRuntime } from "./agent-runtime.ts";
import { loadConfig } from "./config.ts";

const required = {
  API_DATABASE_URL: "postgres://user:pass@db.internal:5432/agora_api",
  REDIS_URL: "redis://cache.internal:6379",
  OPENAI_API_KEY: "sk-test",
  SIGN_UP: "invite",
};

// fails if: the worker starts with a model the Room's memory calls through this runtime that it cannot price, so those
// calls would go unpriced (#1313)
it("refuses to start when MEMORY_MAINTENANCE_MODEL has no price", () => {
  expect(() => createAgentRuntime(loadConfig({ ...required, MEMORY_MAINTENANCE_MODEL: "gpt-unpriced" }))).toThrow(
    "No price in model-prices.ts for: gpt-unpriced",
  );
});

it("starts with the default models", () => {
  expect(() => createAgentRuntime(loadConfig({ ...required, CALLS: "on" }))).not.toThrow();
});
