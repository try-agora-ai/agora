import { randomBytes } from "node:crypto";
import { createJsonLogger } from "@agora/domain/logger";
import { testWorkerConnections } from "@agora/domain/testing";
import { inject } from "vitest";
import { createHttpCoreClient } from "../adapters/http-core-client.ts";
import { createHttpCredentialVault } from "../adapters/http-credential-vault.ts";
import { createHttpDriveApi } from "../adapters/http-drive-api.ts";
import { createHttpIndexingAllowance } from "../adapters/http-indexing-allowance.ts";
import { createHttpNotionApi } from "../adapters/http-notion-api.ts";
import {
  createS3BlobStore,
  createS3Bucket,
  removeS3Bucket,
  type S3BlobStoreOptions,
} from "../adapters/s3-blob-store.ts";
import type { SyncRetry, UpsertRetry } from "../config.ts";
import { createDb, type Db } from "../db/db.ts";
import { type Deps, type NotionCadence, systemClock } from "../deps.ts";
import type { RootsReader, SyncLauncher, SyncResumer } from "../ports/sync-launcher.ts";
import type { UpsertLauncher } from "../ports/upsert-launcher.ts";
import type { FinishedUpsert, LaunchRecovery } from "../upserts/upserts.ts";
import { AGORA_API_TOKEN } from "./fake-agora-api.ts";
import { NOTION_VERSION } from "./fake-notion.ts";
import { VAULT_TOKEN } from "./fake-vault.ts";

/** The token the fake Core expects, as the Connectors' in its `CORE_CALLER_TOKENS`. */
export const CORE_TOKEN = "token-of-the-connectors-at-the-core-0000";

/** Retries short enough for a test: three attempts, 100 ms apart. */
const FAST_RETRY: UpsertRetry = { maxAttempts: 3, initialMs: 100, maxMs: 100 };

/** #317: a sync's batches retried as the configuration's defaults say: 12 attempts, from 5 seconds up to 10 minutes. */
export const SYNC_RETRY: SyncRetry = { maxAttempts: 12, initialMs: 5_000, maxMs: 600_000 };

/** #317: a sync's batches retried twice, 50 ms apart: a test sees a sync delayed without waiting an hour. */
export const FAST_SYNC_RETRY: SyncRetry = { maxAttempts: 2, initialMs: 50, maxMs: 50 };

/**
 * #317: a sync's batches retried twice, 50 ms apart, whose delay then sleeps 10 minutes, the longest wait between two
 * attempts: a test sees a signal cut the delay's sleep short.
 */
export const LONG_DELAY_SYNC_RETRY: SyncRetry = { maxAttempts: 2, initialMs: 50, maxMs: 600_000 };

/**
 * A bucket of its own on the test S3 server (compose.yaml, `s3`), for one test file: its name carries a random id, so
 * two runs never share one. The file removes it at its end with `removeTestBucket`.
 */
export async function testBucket(): Promise<S3BlobStoreOptions> {
  const s3Url = inject("s3Url");
  if (s3Url === undefined)
    throw new Error("TEST_S3_URL is missing. Copy .env.example to .env and run: bun run infra:up");
  const url = new URL(s3Url);
  const options = {
    endpoint: url.origin,
    region: "us-east-1",
    bucket: `agora-test-${randomBytes(4).toString("hex")}`,
    accessKeyId: decodeURIComponent(url.username),
    secretAccessKey: decodeURIComponent(url.password),
    forcePathStyle: true,
  };
  await createS3Bucket(options);
  return options;
}

export const removeTestBucket = (bucket: S3BlobStoreOptions | undefined): Promise<void> =>
  bucket === undefined ? Promise.resolve() : removeS3Bucket(bucket);

/** This Vitest worker's database, made from the Connectors' migrations; the caller closes it with `closeDb`. */
export function testDb(): Db {
  return createDb({ url: testWorkerConnections().databaseUrl, max: 4 });
}

/** Where nothing listens: a dependency a test does not reach. */
const NOWHERE = "http://127.0.0.1:9";

/** The sync launcher of a test that starts no sync: one started fails loudly. */
const unusedSyncLauncher: SyncLauncher = {
  launch: () => Promise.reject(new Error("This test starts no sync")),
  close: () => Promise.resolve(),
};

/** The resumer of a test that reconnects nothing: one asked for fails loudly. */
const unusedSyncResumer: SyncResumer = {
  resume: () => Promise.reject(new Error("This test reconnects no sync")),
};

/**
 * #318: the roots reader of a test that does not run their read: every connector of Notion asks for one, and a test of
 * the roots hands its own.
 */
const idleRootsReader: RootsReader = { read: () => Promise.resolve() };

/**
 * The Connectors' deps over the worker's database, the test bucket and the fake Core at `coreUrl`; and, for a sync
 * (#251), the fake vault and the fake Notion. The upserts that reached their end go to `ended` instead of the metrics,
 * Notion's calls by result to `notionCalls`, and the waits its client sleeps to `notionWaits` instead of being slept (the waits are
 * what the test checks, and the clock does not move); and the same of Google Drive (#253), whose two APIs answer at
 * `driveUrl`, its calls as `api:result`. Each log line goes to `logs` too.
 */
export function testDeps(options: {
  db: Db;
  bucket: S3BlobStoreOptions;
  coreUrl: string;
  launcher: UpsertLauncher;
  retry?: UpsertRetry;
  ended?: FinishedUpsert[];
  /** #325: each round of the recovery of launches, instead of the metrics. */
  recoveries?: LaunchRecovery[];
  vaultUrl?: string;
  /** ADR-0159 (#1350): the API asked whether a workspace may index more; without it, every workspace may. */
  agoraApiUrl?: string;
  notionUrl?: string;
  syncLauncher?: SyncLauncher;
  syncResumer?: SyncResumer;
  rootsReader?: RootsReader;
  notionWaits?: number[];
  /** #316: runs in each wait the Notion client sleeps, after it is recorded: a test acts while a 429 is waited out. */
  onNotionWait?: () => Promise<void>;
  notionCalls?: string[];
  /** The longest 429 wait the Notion client sleeps itself; a longer one goes to the sync's workflow. */
  notionInlineWaitMs?: number;
  /** How long a call to Notion waits for its answer; 10 s by default. */
  notionTimeoutMs?: number;
  /** #252: how far behind Notion each cycle started, instead of the metric. */
  cycleLags?: number[];
  /** #252: the cycle and the sweep of a synced connector; by default the configuration's (2 and 10 minutes). */
  notionCadence?: NotionCadence;
  driveUrl?: string;
  driveWaits?: number[];
  /** #316: runs in each wait the Drive client sleeps, after it is recorded: a test acts while a 429 is waited out. */
  onDriveWait?: () => Promise<void>;
  driveCalls?: string[];
  /** The longest wait the Drive client sleeps itself; a longer one goes to the sync's workflow. */
  driveInlineWaitMs?: number;
  /** #254: the wait between two cycles of a synced Drive connector; by default the configuration's 5 minutes. */
  driveCycleMs?: number;
  /** #254: how far behind Drive each cycle started, instead of the metric. */
  driveCycleLags?: number[];
  /** #317: each sync that became delayed, as `provider:reason`, instead of the metric. */
  delays?: string[];
  logs?: string[];
}): Deps {
  const logger = createJsonLogger({ level: "debug", write: (line) => options.logs?.push(line) });
  return {
    db: options.db,
    blobs: createS3BlobStore(options.bucket),
    core: createHttpCoreClient({ url: options.coreUrl, token: CORE_TOKEN, timeoutMs: 10_000 }),
    launcher: options.launcher,
    indexing: createHttpIndexingAllowance(
      options.agoraApiUrl === undefined
        ? undefined
        : { url: options.agoraApiUrl, token: AGORA_API_TOKEN, timeoutMs: 10_000, logger },
    ),
    vault: createHttpCredentialVault({ url: options.vaultUrl ?? NOWHERE, token: VAULT_TOKEN, timeoutMs: 10_000 }),
    notion: (token, beforeEachCall) =>
      createHttpNotionApi({
        url: options.notionUrl ?? NOWHERE,
        version: NOTION_VERSION,
        token,
        minIntervalMs: 0,
        maxRateLimitWaits: 5,
        maxInlineWaitMs: options.notionInlineWaitMs ?? 10_000,
        timeoutMs: options.notionTimeoutMs ?? 10_000,
        now: () => 0,
        sleep: (ms) => {
          options.notionWaits?.push(ms);
          return options.onNotionWait?.() ?? Promise.resolve();
        },
        recordCall: (result) => options.notionCalls?.push(result),
        beforeEachCall,
      }),
    drive: (token, beforeEachCall) =>
      createHttpDriveApi({
        driveUrl: options.driveUrl ?? NOWHERE,
        sheetsUrl: options.driveUrl ?? NOWHERE,
        token,
        minIntervalMs: { drive: 0, sheets: 0 },
        maxRateLimitWaits: 5,
        maxInlineWaitMs: options.driveInlineWaitMs ?? 10_000,
        timeoutMs: 10_000,
        now: () => 0,
        sleep: (ms) => {
          options.driveWaits?.push(ms);
          return options.onDriveWait?.() ?? Promise.resolve();
        },
        recordCall: (api, result) => options.driveCalls?.push(`${api}:${result}`),
        beforeEachCall,
      }),
    syncLauncher: options.syncLauncher ?? unusedSyncLauncher,
    syncResumer: options.syncResumer ?? unusedSyncResumer,
    rootsReader: options.rootsReader ?? idleRootsReader,
    driveCycleMs: options.driveCycleMs ?? 300_000,
    notionCadence: options.notionCadence ?? { cycleMs: 120_000, sweepMs: 600_000 },
    clock: systemClock,
    logger,
    upsertRetry: options.retry ?? FAST_RETRY,
    recordUpsertEnd: (upsert) => options.ended?.push(upsert),
    recordLaunchRecovery: (recovery) => options.recoveries?.push(recovery),
    recordDriveCycleLag: (lagMs) => options.driveCycleLags?.push(lagMs),
    recordNotionCycleLag: (lagMs) => options.cycleLags?.push(lagMs),
    recordSyncDelayed: (provider, reason) => options.delays?.push(`${provider}:${reason}`),
  };
}
