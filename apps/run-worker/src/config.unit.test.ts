import { expect, it } from "vitest";
import { ConfigError, loadConfig, loadTelemetryConfig } from "./config.ts";

const required = {
  API_DATABASE_URL: "postgres://user:pass@db.internal:5432/agora_api",
  REDIS_URL: "redis://cache.internal:6379",
  OPENAI_API_KEY: "sk-test",
};

// fails if: the starting values of #18 (items 9 and 11) are not the ones the worker runs with when nothing is set, or
// a run left queued without its workflow waits longer than a few seconds to be launched again (ADR-0034)
it("with only the required variables, a run uses the starting values of #18", () => {
  expect(loadConfig(required)).toEqual({
    databaseUrl: "postgres://user:pass@db.internal:5432/agora_api",
    redisUrl: "redis://cache.internal:6379",
    temporal: { address: "localhost:7233", namespace: "default" },
    openai: { apiKey: "sk-test" },
    logLevel: "info",
    maxHeartbeatThrottleMs: 2_000,
    shutdownGraceMs: 0,
    stuck: { afterMs: 600_000, checkEveryMs: 60_000 },
    relaunch: { afterMs: 5_000, checkEveryMs: 5_000 },
    run: {
      heartbeatIntervalMs: 2_000,
      heartbeatTimeoutMs: 30_000,
      modelTimeoutMs: 600_000,
      modelMaxAttempts: 3,
      contextTokens: 16_000,
    },
  });
});

// fails if: the worker starts without the model's key or the database, or the error does not name what is missing
it.each(["OPENAI_API_KEY", "API_DATABASE_URL", "REDIS_URL"])("refuses to start without %s, naming it", (name) => {
  const env: Record<string, string> = { ...required };
  delete env[name];

  expect(() => loadConfig(env)).toThrow(ConfigError);
  expect(() => loadConfig(env)).toThrow(`${name} is required`);
});

// fails if: Temporal Cloud's settings are read wrong, so the worker connects without TLS or to another namespace
it("reads Temporal Cloud's address, namespace and API key", () => {
  const config = loadConfig({
    ...required,
    TEMPORAL_ADDRESS: "us-east-1.aws.api.temporal.io:7233",
    TEMPORAL_NAMESPACE: "agora.a1b2c",
    TEMPORAL_API_KEY: "key",
  });

  expect(config.temporal).toEqual({
    address: "us-east-1.aws.api.temporal.io:7233",
    namespace: "agora.a1b2c",
    apiKey: "key",
  });
});

// fails if: the worker exports telemetry without an OTLP endpoint (development and tests), or ignores the switch-off
it.each([
  { env: {}, enabled: false },
  { env: { OTEL_EXPORTER_OTLP_ENDPOINT: "" }, enabled: false },
  { env: { OTEL_SERVICE_NAME: "agora-run-worker" }, enabled: false },
  { env: { OTEL_EXPORTER_OTLP_ENDPOINT: "https://otlp.example.com/otlp" }, enabled: true },
  { env: { OTEL_EXPORTER_OTLP_ENDPOINT: "https://otlp.example.com/otlp", OTEL_SDK_DISABLED: "true" }, enabled: false },
])("telemetry is on only with an OTLP endpoint: $env", ({ env, enabled }) => {
  expect(loadTelemetryConfig(env)).toEqual({ enabled });
});
