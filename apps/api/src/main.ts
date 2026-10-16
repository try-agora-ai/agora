import { createServer } from "node:http";
import {
  createBetterAuthIdentity,
  createDb,
  createJsonLogger,
  createRedis,
  type Deps,
  errorFields,
  systemClock,
} from "@agora/domain";
import { getRequestListener } from "@hono/node-server";
import { createApp } from "./app.ts";
import { ConfigError, loadConfig } from "./config.ts";
import { createShutdown } from "./shutdown.ts";

function start() {
  const config = loadConfig();
  const logger = createJsonLogger({ level: config.logLevel });
  const errorOptions = { fullErrorStack: config.fullErrorStack };

  const db = createDb({
    url: config.databaseUrl,
    onPoolError: (error) => logger.error("postgres pool error", errorFields(error, errorOptions)),
  });
  const redis = createRedis({
    url: config.redisUrl,
    onError: (error) => logger.warn("redis connection error", errorFields(error, errorOptions)),
  });
  const deps: Deps = {
    db,
    redis,
    clock: systemClock,
    logger,
    identity: createBetterAuthIdentity({ db, redis, clock: systemClock, logger, ...config.auth }),
  };

  const server = createServer(getRequestListener(createApp(deps, errorOptions).fetch));
  const shutdown = createShutdown(server, deps, config.shutdownTimeoutMs);
  server.listen(config.port, () => logger.info("api listening", { port: config.port }));

  let closing = false;
  const stop = (signal: string) => {
    if (closing) return;
    closing = true;
    logger.info("shutting down", { signal });
    // shutdown() logs each failure and resolves with the exit code; the rejection handler covers what it could not foresee.
    void shutdown().then(
      (code) => process.exit(code),
      (error: unknown) => {
        logger.error("shutdown failed", errorFields(error));
        process.exit(1);
      },
    );
  };
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));
}

try {
  start();
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  // The API does not start without valid configuration; the message names the variable.
  createJsonLogger().error("api refused to start", { reason: error.message });
  process.exit(1);
}
