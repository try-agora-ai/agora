import { createServer } from "node:http";
import { createJsonLogger } from "@agora/domain";
import { getRequestListener } from "@hono/node-server";
import { createApp } from "./app.ts";
import { ConfigError, loadConfig } from "./config.ts";
import { createDeps } from "./deps.ts";
import { createShutdown, exitOnSignals } from "./shutdown.ts";

function start() {
  const config = loadConfig();
  const logger = createJsonLogger({ level: config.logLevel });
  const errorOptions = { fullErrorStack: config.fullErrorStack };
  const deps = createDeps(config, logger);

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
