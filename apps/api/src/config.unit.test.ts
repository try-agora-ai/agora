import { expect, it } from "vitest";
import { ConfigError, loadConfig, loadMigrateConfig } from "./config.ts";

const valid = {
  API_DATABASE_URL: "postgres://user:pass@db.internal:5432/agora_api",
  REDIS_URL: "redis://cache.internal:6379",
};

// fails if: the API starts without knowing where the database is, or the message does not name the variable
it.each([
  { missing: "API_DATABASE_URL", env: { REDIS_URL: valid.REDIS_URL } },
  { missing: "REDIS_URL", env: { API_DATABASE_URL: valid.API_DATABASE_URL } },
])("refuses to start without $missing and names it", ({ missing, env }) => {
  expect(() => loadConfig(env)).toThrow(ConfigError);
  expect(() => loadConfig(env)).toThrow(missing);
});

it("lists every missing variable at once", () => {
  expect(() => loadConfig({})).toThrow(/API_DATABASE_URL.*REDIS_URL/s);
});

it("an empty required variable counts as missing", () => {
  expect(() => loadConfig({ ...valid, REDIS_URL: "" })).toThrow("REDIS_URL");
});

it("rejects a PORT that is not a number", () => {
  expect(() => loadConfig({ ...valid, PORT: "abc" })).toThrow("PORT");
});

it("uses the defaults when only the required variables are set", () => {
  expect(loadConfig(valid)).toEqual({
    port: 3000,
    logLevel: "info",
    databaseUrl: "postgres://user:pass@db.internal:5432/agora_api",
    redisUrl: "redis://cache.internal:6379",
    fullErrorStack: false,
  });
});

// fails if: full error messages can be enabled outside an explicitly selected development environment
it("full error stacks require both development and the explicit flag", () => {
  expect(loadConfig({ ...valid, NODE_ENV: "development" }).fullErrorStack).toBe(false);
  expect(loadConfig({ ...valid, NODE_ENV: "development", LOG_ERROR_STACK_FULL: "false" }).fullErrorStack).toBe(false);
  expect(loadConfig({ ...valid, NODE_ENV: "development", LOG_ERROR_STACK_FULL: "true" }).fullErrorStack).toBe(true);
  expect(() => loadConfig({ ...valid, LOG_ERROR_STACK_FULL: "true" })).toThrow("LOG_ERROR_STACK_FULL");
  expect(() => loadConfig({ ...valid, NODE_ENV: "production", LOG_ERROR_STACK_FULL: "true" })).toThrow(
    "LOG_ERROR_STACK_FULL",
  );
  expect(() => loadConfig({ ...valid, NODE_ENV: "test", LOG_ERROR_STACK_FULL: "true" })).toThrow(
    "LOG_ERROR_STACK_FULL",
  );
  expect(() => loadConfig({ ...valid, NODE_ENV: "development", LOG_ERROR_STACK_FULL: "yes" })).toThrow(
    "LOG_ERROR_STACK_FULL",
  );
});

// fails if: an unsupported NODE_ENV silently starts the API even with full stacks disabled
it("rejects an unsupported NODE_ENV when full error stacks are disabled", () => {
  expect(() => loadConfig({ ...valid, NODE_ENV: "staging", LOG_ERROR_STACK_FULL: "false" })).toThrow("NODE_ENV");
});

it("reads PORT and LOG_LEVEL from the environment", () => {
  expect(loadConfig({ ...valid, PORT: "8080", LOG_LEVEL: "debug" })).toMatchObject({ port: 8080, logLevel: "debug" });
});

it("the migrations command only requires the database URL", () => {
  expect(loadMigrateConfig({ API_DATABASE_URL: valid.API_DATABASE_URL })).toEqual({
    databaseUrl: "postgres://user:pass@db.internal:5432/agora_api",
    migrationsDir: undefined,
  });
  expect(() => loadMigrateConfig({})).toThrow("API_DATABASE_URL");
});
