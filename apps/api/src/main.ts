import { createJsonLogger } from "@agora/domain/logger";
import { ConfigError, loadConfig } from "./config.ts";

function readConfig() {
  try {
    return loadConfig();
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    // The API does not start without valid configuration; the message names the variable.
    createJsonLogger().error("api refused to start", { reason: error.message });
    process.exit(1);
  }
}

const config = readConfig();
// The rest of the API (the database, Redis and the login) loads only once the configuration holds, so a refusal
// answers at once instead of after loading code it will not run (#160).
const [{ createDeps }, { startServer }] = await Promise.all([import("./deps.ts"), import("./server.ts")]);
startServer(createDeps(config, createJsonLogger({ level: config.logLevel })), config);
