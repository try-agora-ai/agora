import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createJsonLogger, errorFields } from "@agora/domain/logger";
import { applyMigrations, ensureDatabase } from "@agora/domain/migrate";
import {
  exportLog,
  recordDriveCall,
  recordDriveCycleLag,
  recordNotionCall,
  recordNotionCycleLag,
  recordSyncDelayed,
  recordUpsertEnd,
  recordUpsertLaunchRecovery,
  shutdownTelemetry,
  traceFields,
  traceHeaders,
} from "@agora/telemetry";
import { serve } from "@hono/node-server";
import { NativeConnection } from "@temporalio/worker";
import { createHttpCoreClient } from "./adapters/http-core-client.ts";
import { createHttpCredentialVault } from "./adapters/http-credential-vault.ts";
import { createHttpDriveApi } from "./adapters/http-drive-api.ts";
import { createHttpIndexingAllowance } from "./adapters/http-indexing-allowance.ts";
import { createHttpNotionApi } from "./adapters/http-notion-api.ts";
import { createS3BlobStore } from "./adapters/s3-blob-store.ts";
import { createTemporalSyncLauncher } from "./adapters/temporal-sync-launcher.ts";
import { createTemporalUpsertLauncher } from "./adapters/temporal-upsert-launcher.ts";
import { ConfigError, loadConfig } from "./config.ts";
import { closeDb, createDb } from "./db/db.ts";
import { type Deps, systemClock } from "./deps.ts";
import { createApp } from "./http/app.ts";
import { startLaunchRecovery } from "./upserts/launch-recovery.ts";
import { createSyncWorker, createUpsertWorker, workflowsPath } from "./worker.ts";

// How long the exit waits for the telemetry to send what is queued; an exporter that is down never holds it longer.
const TELEMETRY_SHUTDOWN_MS = 3_000;
// #251: the vault renews a token with the provider before it answers, within its own 10 s; Notion answers a page of
// blocks in well under its 60 s; a call waits out at most five 429s of up to 10 s each, and a longer wait, or a sixth,
// is slept by the sync's workflow, durably, so no activity stays open for minutes.
const VAULT_TIMEOUT_MS = 20_000;
// ADR-0159 (#1350): the API reads a plan and a snapshot to answer; past this, the document goes without its answer.
const INDEXING_ALLOWANCE_TIMEOUT_MS = 5_000;
const NOTION_TIMEOUT_MS = 60_000;
const NOTION_RATE_LIMIT_WAITS = 5;
const NOTION_INLINE_WAIT_MS = 10_000;
// #253: the same for Google, whose export of a Doc or download of a 50 MB file can take longer than a page of Notion.
// Google sends no `Retry-After` most of the time: the client waits 1, 2, 4 and 8 s, and hands the 16 s to the
// workflow.
const DRIVE_TIMEOUT_MS = 120_000;
const DRIVE_RATE_LIMIT_WAITS = 5;
const DRIVE_INLINE_WAIT_MS = 10_000;
// #325: how often each replica looks for upserts whose launch Temporal has not confirmed.
const LAUNCH_RECOVERY_EVERY_MS = 15_000;
/** The migrations next to the code: `migrations/` beside `src/` in the repository, and beside `dist/` in the image. */
const MIGRATIONS_DIR = fileURLToPath(new URL("../migrations", import.meta.url));

function readConfig() {
  try {
    return loadConfig();
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    // The service does not start without valid configuration; the message names the variable.
    createJsonLogger().error("connectors refused to start", { reason: error.message });
    process.exit(1);
  }
}

const config = readConfig();
// Each line carries its trace and goes to OTLP too when the telemetry is on (`instrument.ts`), as in the API.
const logger = createJsonLogger({ level: config.logLevel, context: traceFields, forward: exportLog });

try {
  // ADR-0042's choice for a service with its own database: the migrations at startup, under the runner's lock.
  if (config.createDatabase) await ensureDatabase(config.databaseUrl);
  const { applied } = await applyMigrations({ databaseUrl: config.databaseUrl, migrationsDir: MIGRATIONS_DIR });
  if (applied.length > 0) logger.info("connectors migrations applied", { applied });
} catch (error) {
  logger.error("connectors refused to start", errorFields(error));
  process.exit(1);
}

const db = createDb({
  url: config.databaseUrl,
  onPoolError: (error) => logger.error("postgres pool error", errorFields(error)),
});
const syncs = createTemporalSyncLauncher({ ...config.temporal, retry: config.sync.retry });
const deps: Deps = {
  db,
  blobs: createS3BlobStore(config.s3),
  // #332: an indexing goes on in the trace of the activity that asked for it.
  core: createHttpCoreClient({ ...config.core, traceHeaders }),
  launcher: createTemporalUpsertLauncher(config.temporal),
  indexing: createHttpIndexingAllowance(
    config.agoraApi && { ...config.agoraApi, timeoutMs: INDEXING_ALLOWANCE_TIMEOUT_MS, logger },
  ),
  vault: createHttpCredentialVault(config.credentials && { ...config.credentials, timeoutMs: VAULT_TIMEOUT_MS }),
  notion: (token, beforeEachCall) =>
    createHttpNotionApi({
      ...config.notion,
      token,
      maxRateLimitWaits: NOTION_RATE_LIMIT_WAITS,
      maxInlineWaitMs: NOTION_INLINE_WAIT_MS,
      timeoutMs: NOTION_TIMEOUT_MS,
      now: () => Date.now(),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      recordCall: recordNotionCall,
      beforeEachCall,
    }),
  drive: (token, beforeEachCall) =>
    createHttpDriveApi({
      ...config.drive,
      token,
      maxRateLimitWaits: DRIVE_RATE_LIMIT_WAITS,
      maxInlineWaitMs: DRIVE_INLINE_WAIT_MS,
      timeoutMs: DRIVE_TIMEOUT_MS,
      now: () => Date.now(),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      recordCall: recordDriveCall,
      beforeEachCall,
    }),
  syncLauncher: syncs,
  syncResumer: syncs,
  rootsReader: syncs,
  driveCycleMs: config.driveCycleMs,
  notionCadence: config.notionCadence,
  clock: systemClock,
  logger,
  upsertRetry: config.upsert.retry,
  recordUpsertEnd,
  recordLaunchRecovery: recordUpsertLaunchRecovery,
  recordDriveCycleLag,
  recordNotionCycleLag,
  recordSyncDelayed,
};

// The image carries the workflows bundled by the build next to this file; from source they are bundled now.
const bundle = fileURLToPath(new URL("./workflow-bundle.js", import.meta.url));
const connection = await NativeConnection.connect({
  address: config.temporal.address,
  ...(config.temporal.apiKey === undefined ? {} : { tls: true, apiKey: config.temporal.apiKey }),
});
const workflows = existsSync(bundle) ? { workflowBundle: { codePath: bundle } } : { workflowsPath };
const worker = await createUpsertWorker({
  connection,
  namespace: config.temporal.namespace,
  deps,
  concurrency: config.upsert.concurrency,
  workflows,
});
// #251: the syncs of the connectors, on the Connectors' own queue, beside the upsert queue.
const syncWorker = await createSyncWorker({
  connection,
  namespace: config.temporal.namespace,
  deps,
  concurrency: config.sync.concurrency,
  rootsConcurrency: config.roots.concurrency,
  workflows,
});
const server = serve({ fetch: createApp(deps, { apiToken: config.apiToken }).fetch, port: config.port });
const launchRecovery = startLaunchRecovery(deps, LAUNCH_RECOVERY_EVERY_MS);

logger.info("connectors started", { port: config.port, namespace: config.temporal.namespace });
try {
  // The SDK stops the worker on SIGTERM and SIGINT: run() resolves once activities in flight were handed back.
  await Promise.all([worker.run(), syncWorker.run()]);
  logger.info("connectors stopped");
} finally {
  server.close();
  await launchRecovery.stop();
  await connection.close();
  await Promise.allSettled([deps.launcher.close(), deps.syncLauncher.close(), closeDb(db)]);
  await shutdownTelemetry(TELEMETRY_SHUTDOWN_MS);
}
process.exit(0);
