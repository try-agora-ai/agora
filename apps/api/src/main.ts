import {
  createBetterAuthIdentity,
  createDb,
  createJsonLogger,
  createLogMailer,
  createRedis,
  type Deps,
  errorFields,
  systemClock,
} from "@agora/domain";
import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { ConfigError, loadConfig } from "./config.ts";
import { shutdown } from "./shutdown.ts";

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
  // No email provider is chosen yet (#10): emails are logged, without address, text or token, and not sent.
  const mailer = createLogMailer(logger);
  const deps: Deps = {
    db,
    redis,
    clock: systemClock,
    logger,
    mailer,
    // The login routes sit on the web's origin (BETTER_AUTH_URL), so the links in emails point there too.
    webOrigin: new URL(config.auth.baseUrl).origin,
    identity: createBetterAuthIdentity({ db, redis, clock: systemClock, logger, mailer, ...config.auth }),
  };

  const server = serve({ fetch: createApp(deps, errorOptions).fetch, port: config.port }, (info) => {
    logger.info("api listening", { port: info.port });
  });

  let closing = false;
  const stop = (signal: string) => {
    if (closing) return;
    closing = true;
    logger.info("shutting down", { signal });
    // shutdown() logs each failure and resolves with the exit code; the rejection handler covers what it could not foresee.
    void shutdown(server, deps).then(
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
