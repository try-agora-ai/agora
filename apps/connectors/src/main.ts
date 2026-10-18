import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createJsonLogger, errorFields } from "@agora/domain/logger";
import { applyMigrations, ensureDatabase } from "@agora/domain/migrate";
import { exportLog, recordUpsertEnd, shutdownTelemetry, traceFields } from "@agora/telemetry";
import { serve } from "@hono/node-server";
import { NativeConnection } from "@temporalio/worker";
import { createHttpCoreClient } from "./adapters/http-core-client.ts";
import { createS3BlobStore } from "./adapters/s3-blob-store.ts";
import { createTemporalUpsertLauncher } from "./adapters/temporal-upsert-launcher.ts";
import { ConfigError, loadConfig } from "./config.ts";
import { closeDb, createDb } from "./db/db.ts";
import { type Deps, systemClock } from "./deps.ts";
import { createApp } from "./http/app.ts";
import { createUpsertWorker, workflowsPath } from "./worker.ts";

// How long the exit waits for the telemetry to send what is queued; an exporter that is down never holds it longer.
const TELEMETRY_SHUTDOWN_MS = 3_000;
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
const deps: Deps = {
  db,
  blobs: createS3BlobStore(config.s3),
  core: createHttpCoreClient(config.core),
  launcher: createTemporalUpsertLauncher(config.temporal),
  clock: systemClock,
  logger,
  upsertRetry: config.upsert.retry,
  recordUpsertEnd,
};

// The image carries the workflows bundled by the build next to this file; from source they are bundled now.
const bundle = fileURLToPath(new URL("./workflow-bundle.js", import.meta.url));
const connection = await NativeConnection.connect({
  address: config.temporal.address,
  ...(config.temporal.apiKey === undefined ? {} : { tls: true, apiKey: config.temporal.apiKey }),
});
const worker = await createUpsertWorker({
  connection,
  namespace: config.temporal.namespace,
  deps,
  concurrency: config.upsert.concurrency,
  workflows: existsSync(bundle) ? { workflowBundle: { codePath: bundle } } : { workflowsPath },
});
const server = serve({ fetch: createApp(deps, { apiToken: config.apiToken }).fetch, port: config.port });

logger.info("connectors started", { port: config.port, namespace: config.temporal.namespace });
try {
  // The SDK stops the worker on SIGTERM and SIGINT: run() resolves once activities in flight were handed back.
  await worker.run();
  logger.info("connectors stopped");
} finally {
  server.close();
  await connection.close();
  await Promise.allSettled([deps.launcher.close(), closeDb(db)]);
  await shutdownTelemetry(TELEMETRY_SHUTDOWN_MS);
}
process.exit(0);
