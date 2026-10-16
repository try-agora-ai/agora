import { createJsonLogger } from "@agora/domain/logger";
import { exportLog, shutdownTelemetry, traceFields } from "@agora/telemetry";
import { ConfigError, loadConfig } from "./config.ts";

// How long the exit waits for the telemetry to send what is queued; an exporter that is down never holds it longer.
const TELEMETRY_SHUTDOWN_MS = 3_000;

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
// Each line carries its trace and goes to OTLP too when the telemetry is on (`instrument.ts`); otherwise both are
// no-ops and the lines are as before.
const logger = createJsonLogger({ level: config.logLevel, context: traceFields, forward: exportLog });
startServer(createDeps(config, logger), config, {
  on: (signal, listener) => process.on(signal, listener),
  exit: (code) => void shutdownTelemetry(TELEMETRY_SHUTDOWN_MS).then(() => process.exit(code)),
});
