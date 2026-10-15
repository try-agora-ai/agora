import { expect, it } from "vitest";
import { ConfigError, loadConfig, loadMigrateConfig } from "./config.ts";

const valid = {
  API_DATABASE_URL: "postgres://user:pass@db.internal:5432/agora_api",
  REDIS_URL: "redis://cache.internal:6379",
  BETTER_AUTH_SECRET: "a-secret-of-at-least-thirty-two-characters",
  BETTER_AUTH_URL: "https://app.example.com/api/auth",
  GOOGLE_CLIENT_ID: "google-id",
  GOOGLE_CLIENT_SECRET: "google-secret",
  MICROSOFT_CLIENT_ID: "microsoft-id",
  MICROSOFT_CLIENT_SECRET: "microsoft-secret",
};

// fails if: the API starts without knowing where the database is, or the message does not name the variable
it.each([
  { missing: "API_DATABASE_URL", env: { REDIS_URL: valid.REDIS_URL } },
  { missing: "REDIS_URL", env: { API_DATABASE_URL: valid.API_DATABASE_URL } },
])("refuses to start without $missing and names it", ({ missing, env }) => {
  expect(() => loadConfig(env)).toThrow(ConfigError);
  expect(() => loadConfig(env)).toThrow(missing);
});

// fails if: the API starts without what the login needs, or the message does not name the variable
it.each([
  "BETTER_AUTH_SECRET",
  "BETTER_AUTH_URL",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "MICROSOFT_CLIENT_ID",
  "MICROSOFT_CLIENT_SECRET",
])("refuses to start without %s and names it", (missing) => {
  const env = Object.fromEntries(Object.entries(valid).filter(([name]) => name !== missing));
  expect(() => loadConfig(env)).toThrow(ConfigError);
  expect(() => loadConfig(env)).toThrow(missing);
});

// fails if: a guessable secret or a login address that is not http(s) is accepted
it.each([
  { name: "a secret shorter than 32 characters", env: { BETTER_AUTH_SECRET: "short" }, variable: "BETTER_AUTH_SECRET" },
  {
    name: "a login address that is not http(s)",
    env: { BETTER_AUTH_URL: "ftp://x/api/auth" },
    variable: "BETTER_AUTH_URL",
  },
])("rejects $name", ({ env, variable }) => {
  expect(() => loadConfig({ ...valid, ...env })).toThrow(variable);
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
    auth: {
      secret: "a-secret-of-at-least-thirty-two-characters",
      baseUrl: "https://app.example.com/api/auth",
      google: { clientId: "google-id", clientSecret: "google-secret" },
      microsoft: { clientId: "microsoft-id", clientSecret: "microsoft-secret" },
    },
  });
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
