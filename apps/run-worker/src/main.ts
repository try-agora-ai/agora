import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  closeDb,
  createDb,
  createJsonLogger,
  createPiAgentRuntime,
  createRedis,
  errorFields,
  reportStuckRuns,
  systemClock,
} from "@agora/domain";
import { NativeConnection } from "@temporalio/worker";
import { ConfigError, loadConfig } from "./config.ts";
import { createRunWorker, workflowsPath } from "./worker.ts";

function readConfig() {
  try {
    return loadConfig();
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    // The worker does not start without valid configuration; the message names the variable.
    createJsonLogger().error("run worker refused to start", { reason: error.message });
    process.exit(1);
  }
}

const config = readConfig();
const logger = createJsonLogger({ level: config.logLevel });
const db = createDb({
  url: config.databaseUrl,
  onPoolError: (error) => logger.error("postgres pool error", errorFields(error)),
});
const redis = createRedis({
  url: config.redisUrl,
  onError: (error) => logger.warn("redis connection error", errorFields(error)),
});
const deps = {
  db,
  redis,
  clock: systemClock,
  logger,
  agentRuntime: createPiAgentRuntime({ apiKey: config.openai.apiKey, baseUrl: config.openai.baseUrl }),
};

// The image carries the workflows bundled by the build next to this file; from source they are bundled now.
const bundle = fileURLToPath(new URL("./workflow-bundle.js", import.meta.url));
const connection = await NativeConnection.connect({
  address: config.temporal.address,
  ...(config.temporal.apiKey === undefined ? {} : { tls: true, apiKey: config.temporal.apiKey }),
});
const worker = await createRunWorker({
  connection,
  namespace: config.temporal.namespace,
  deps,
  settings: config.run,
  maxHeartbeatThrottleMs: config.maxHeartbeatThrottleMs,
  shutdownGraceMs: config.shutdownGraceMs,
  workflows: existsSync(bundle) ? { workflowBundle: { codePath: bundle } } : { workflowsPath },
});

// The alert of a run stuck in queued or working (#18, observability), as a warning line.
const stuckCheck = setInterval(() => {
  reportStuckRuns(deps, { stuckAfterMs: config.stuck.afterMs }).catch((error: unknown) =>
    logger.error("stuck run check failed", errorFields(error)),
  );
}, config.stuck.checkEveryMs);

logger.info("run worker started", { namespace: config.temporal.namespace });
try {
  // The SDK stops the worker on SIGTERM and SIGINT: run() resolves once activities in flight were handed back.
  await worker.run();
  logger.info("run worker stopped");
} finally {
  clearInterval(stuckCheck);
  await connection.close();
  await Promise.allSettled([closeDb(db), redis.close()]);
}
