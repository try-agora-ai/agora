import { createJsonLogger } from "@agora/domain";
import { ConfigError, loadConfig } from "./config.ts";
import { createDeps } from "./deps.ts";
import { startServer } from "./server.ts";

function start() {
  const config = loadConfig();
  const logger = createJsonLogger({ level: config.logLevel });
  const deps = createDeps(config, logger);

  startServer(deps, config);
}

try {
  start();
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  // The API does not start without valid configuration; the message names the variable.
  createJsonLogger().error("api refused to start", { reason: error.message });
  process.exit(1);
}
