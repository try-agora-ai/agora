import { expect, it } from "vitest";
import { loadConfig } from "./config.ts";

const required = {
  CONNECTORS_DATABASE_URL: "postgres://agora:agora@localhost:5432/agora_connectors",
  CONNECTORS_API_TOKEN: "token-the-api-uses-on-the-connectors-0000",
  CONNECTORS_CORE_URL: "http://localhost:3100",
  CONNECTORS_CORE_TOKEN: "token-of-the-connectors-at-the-core-0000",
  CONNECTORS_S3_BUCKET: "agora-connectors",
  CONNECTORS_S3_ACCESS_KEY_ID: "agora",
  CONNECTORS_S3_SECRET_ACCESS_KEY: "agora-local-secret",
};

// fails if: the Connectors fall back to the API's database, or start without their own (ADR-0004)
it("the API's database does not stand in for the Connectors' own", () => {
  const { CONNECTORS_DATABASE_URL: _own, ...rest } = required;

  expect(() => loadConfig({ ...rest, API_DATABASE_URL: "postgres://agora:agora@localhost:5432/agora_api" })).toThrow(
    "Invalid environment: CONNECTORS_DATABASE_URL is required",
  );
});

// fails if: a variable of another service's database becomes part of the Connectors' configuration
it("the configuration holds no address of another service's database", () => {
  const config = loadConfig({
    ...required,
    API_DATABASE_URL: "postgres://agora:agora@localhost:5432/agora_api",
    CORE_DATABASE_URL: "postgres://agora:agora@localhost:5432/agora_core",
  });

  expect(JSON.stringify(config)).not.toContain("agora_api");
  expect(JSON.stringify(config)).not.toContain("agora_core");
  expect(config.databaseUrl).toBe("postgres://agora:agora@localhost:5432/agora_connectors");
});

// fails if: the Connectors listen by default on 3200, the credentials vault's port, and the two cannot run side by side
// on a development machine (#243)
it("the Connectors listen on 3300 by default", () => {
  expect(loadConfig(required).port).toBe(3300);
});

// fails if: a token short enough to guess is accepted, or the refusal prints the token instead of the variable's name
it("a short token is refused by the variable's name, never by its value", () => {
  expect(() => loadConfig({ ...required, CONNECTORS_API_TOKEN: "short-secret" })).toThrow(
    "Invalid environment: CONNECTORS_API_TOKEN is invalid (at least 32 characters)",
  );
  expect(() => loadConfig({ ...required, CONNECTORS_API_TOKEN: "short-secret" })).not.toThrow("short-secret");
});

// fails if: the starting values of the queue's throttle and retries change without anyone deciding (#244)
it("the queue starts with 4 upserts at a time and 10 attempts, the wait doubling from 2 seconds up to 5 minutes", () => {
  expect(loadConfig(required).upsert).toEqual({
    concurrency: 4,
    retry: { maxAttempts: 10, initialMs: 2_000, maxMs: 300_000 },
  });
});

// fails if: a first wait longer than the ceiling is accepted, which Temporal refuses only when the first document is
// queued ("RetryPolicy.maximumInterval cannot be less than its initialInterval")
it("a first wait longer than the ceiling is refused at start", () => {
  expect(() =>
    loadConfig({ ...required, CONNECTORS_UPSERT_RETRY_INITIAL_MS: "2000", CONNECTORS_UPSERT_RETRY_MAX_MS: "1000" }),
  ).toThrow(
    "Invalid environment: CONNECTORS_UPSERT_RETRY_INITIAL_MS is invalid (at most CONNECTORS_UPSERT_RETRY_MAX_MS)",
  );
});

// fails if: a first wait equal to the ceiling, a fixed wait between attempts, is refused
it("a first wait equal to the ceiling is accepted", () => {
  expect(
    loadConfig({ ...required, CONNECTORS_UPSERT_RETRY_INITIAL_MS: "1000", CONNECTORS_UPSERT_RETRY_MAX_MS: "1000" })
      .upsert.retry,
  ).toEqual({ maxAttempts: 10, initialMs: 1_000, maxMs: 1_000 });
});

// fails if: a sync's batches are retried otherwise than before #317 without anyone deciding: 12 attempts, the wait
// doubling from 5 seconds up to 10 minutes, about an hour before the sync shows as delayed
it("a sync's batch is tried 12 times, the wait doubling from 5 seconds up to 10 minutes", () => {
  expect(loadConfig(required).sync).toEqual({
    concurrency: 2,
    retry: { maxAttempts: 12, initialMs: 5_000, maxMs: 600_000 },
  });
});

// fails if: a sync's first wait longer than its ceiling is accepted, which Temporal refuses only when the batch fails
it("a sync's first wait longer than its ceiling is refused at start", () => {
  expect(() =>
    loadConfig({ ...required, CONNECTORS_SYNC_RETRY_INITIAL_MS: "2000", CONNECTORS_SYNC_RETRY_MAX_MS: "1000" }),
  ).toThrow("Invalid environment: CONNECTORS_SYNC_RETRY_INITIAL_MS is invalid (at most CONNECTORS_SYNC_RETRY_MAX_MS)");
});

// fails if: the Notion version, its address or its limit of requests change without anyone deciding, or the vault is
// asked without its token (#251)
it("Notion is read at version 2026-03-11, about three calls a second, and the vault comes with its token or not at all", () => {
  expect(loadConfig(required).notion).toEqual({
    url: "https://api.notion.com",
    version: "2026-03-11",
    minIntervalMs: 350,
  });
  expect(loadConfig(required).sync.concurrency).toBe(2);
  expect(loadConfig(required).credentials).toBeUndefined();
  expect(
    loadConfig({
      ...required,
      CONNECTORS_CREDENTIALS_URL: "http://localhost:3200",
      CONNECTORS_CREDENTIALS_TOKEN: "token-of-the-connectors-at-the-vault-000",
    }).credentials,
  ).toEqual({ url: "http://localhost:3200", token: "token-of-the-connectors-at-the-vault-000" });
  expect(() => loadConfig({ ...required, CONNECTORS_CREDENTIALS_URL: "http://localhost:3200" })).toThrow(
    "Invalid environment: CONNECTORS_CREDENTIALS_TOKEN is invalid (the vault needs the Connectors' token)",
  );
});

// fails if: the API is asked without its address, or with another token than the one the API sends the Connectors
// (ADR-0159, #1350)
it("the API is asked about indexing only with its address, and with CONNECTORS_API_TOKEN", () => {
  expect(loadConfig(required).agoraApi).toBeUndefined();
  expect(loadConfig({ ...required, CONNECTORS_AGORA_API_URL: "http://localhost:3000" }).agoraApi).toEqual({
    url: "http://localhost:3000",
    token: "token-the-api-uses-on-the-connectors-0000",
  });
  expect(() => loadConfig({ ...required, CONNECTORS_AGORA_API_URL: "ftp://api" })).toThrow(
    "Invalid environment: CONNECTORS_AGORA_API_URL is invalid",
  );
});

// fails if: a synced connector's cycle or sweep runs at another pace than #252's defaults, or a sweep faster than the
// cycle is taken
it("a synced connector asks Notion what changed every 2 minutes and sweeps out what is gone every 10, both configurable", () => {
  expect(loadConfig(required).notionCadence).toEqual({ cycleMs: 120_000, sweepMs: 600_000 });
  expect(
    loadConfig({
      ...required,
      CONNECTORS_NOTION_CYCLE_INTERVAL_MS: "60000",
      CONNECTORS_NOTION_SWEEP_INTERVAL_MS: "300000",
    }).notionCadence,
  ).toEqual({ cycleMs: 60_000, sweepMs: 300_000 });
  expect(() =>
    loadConfig({
      ...required,
      CONNECTORS_NOTION_CYCLE_INTERVAL_MS: "600000",
      CONNECTORS_NOTION_SWEEP_INTERVAL_MS: "120000",
    }),
  ).toThrow(
    "Invalid environment: CONNECTORS_NOTION_SWEEP_INTERVAL_MS is invalid (at least CONNECTORS_NOTION_CYCLE_INTERVAL_MS)",
  );
});

// fails if: Google's addresses or the pace of calls to Drive and to the Sheets API change without anyone deciding
// (#253); the Sheets API allows 60 reads a minute per user
it("Google Drive is read at Google's addresses, the Sheets API at a call a second", () => {
  expect(loadConfig(required).drive).toEqual({
    driveUrl: "https://www.googleapis.com",
    sheetsUrl: "https://sheets.googleapis.com",
    minIntervalMs: { drive: 100, sheets: 1_000 },
  });
  expect(
    loadConfig({
      ...required,
      CONNECTORS_GOOGLE_DRIVE_API_URL: "http://localhost:4100",
      CONNECTORS_GOOGLE_SHEETS_API_URL: "http://localhost:4100",
    }).drive,
  ).toMatchObject({ driveUrl: "http://localhost:4100", sheetsUrl: "http://localhost:4100" });
});

// fails if: a synced Google Drive connector asks Drive what changed at another pace than #254's 5 minutes, or the pace
// cannot be set
it("a synced Google Drive connector asks Drive what changed every 5 minutes, configurable", () => {
  expect(loadConfig(required).driveCycleMs).toBe(300_000);
  expect(loadConfig({ ...required, CONNECTORS_GOOGLE_DRIVE_CYCLE_INTERVAL_MS: "60000" }).driveCycleMs).toBe(60_000);
});
