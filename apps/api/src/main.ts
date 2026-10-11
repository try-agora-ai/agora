import { closeDb, createDb, createJsonLogger, createRedis, type Deps, errorFields, systemClock } from "@agora/domain";
import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { ConfigError, loadConfig } from "./config.ts";

function start() {
  const config = loadConfig();
  const logger = createJsonLogger({ level: config.logLevel });

  const deps: Deps = {
    db: createDb({
      url: config.databaseUrl,
      onPoolError: (error) => logger.error("postgres pool error", errorFields(error)),
    }),
    redis: createRedis({
      url: config.redisUrl,
      onError: (error) => logger.warn("redis connection error", errorFields(error)),
    }),
    clock: systemClock,
    logger,
  };

  const server = serve({ fetch: createApp(deps).fetch, port: config.port }, (info) => {
    logger.info("api listening", { port: info.port });
  });

  let closing = false;
  const shutdown = (signal: string) => {
    if (closing) return;
    closing = true;
    logger.info("shutting down", { signal });
    server.close(async () => {
      await Promise.allSettled([closeDb(deps.db), deps.redis.close()]);
      process.exit(0);
    });
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

try {
  start();
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  // The API does not start without valid configuration; the message names the variable.
  createJsonLogger().error("api refused to start", { reason: error.message });
  process.exit(1);
}
