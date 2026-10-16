import { createServer } from "node:http";
import {
  createBetterAuthIdentity,
  createDb,
  createJsonLogger,
  createLogMailer,
  createOpenAiModels,
  createRedis,
  type Deps,
  errorFields,
  systemClock,
} from "@agora/domain";
import { getRequestListener } from "@hono/node-server";
import { createApp } from "./app.ts";
import { ConfigError, loadConfig } from "./config.ts";
import { createShutdown, exitOnSignals } from "./shutdown.ts";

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
    modelProviders: [createOpenAiModels()],
    // The login routes sit on the web's origin (BETTER_AUTH_URL), so the links in emails point there too.
    webOrigin: new URL(config.auth.baseUrl).origin,
    identity: createBetterAuthIdentity({ db, redis, clock: systemClock, logger, mailer, ...config.auth }),
  };

  const server = createServer(getRequestListener(createApp(deps, errorOptions).fetch));
  exitOnSignals(createShutdown(server, deps, config.shutdownTimeoutMs), logger);
  server.listen(config.port, () => logger.info("api listening", { port: config.port }));
}

try {
  start();
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  // The API does not start without valid configuration; the message names the variable.
  createJsonLogger().error("api refused to start", { reason: error.message });
  process.exit(1);
}
