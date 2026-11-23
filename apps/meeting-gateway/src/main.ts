import { setTimeout as sleep } from "node:timers/promises";
import { createJsonLogger, errorFields } from "@agora/domain/logger";
import { exportLog, shutdownTelemetry, traceFields } from "@agora/telemetry";
import { createHttpAgoraApi } from "./adapters/agora-api/http-agora-api.ts";
import { createChromeMeetingBrowser } from "./adapters/browser/chrome-meeting-browser.ts";
import { createLiveKitCallChannel } from "./adapters/livekit/livekit-call-channel.ts";
import { ConfigError, loadConfig } from "./config.ts";
import { createGateway } from "./gateway.ts";
import { AgoraApiError } from "./ports/agora-api.ts";

// How long the exit waits for the telemetry to send what is queued; an exporter that is down never holds it longer.
const TELEMETRY_SHUTDOWN_MS = 3_000;

function readConfig() {
  try {
    return loadConfig();
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    // The service does not start without valid configuration; the message names the variable.
    createJsonLogger().error("meeting gateway refused to start", { reason: error.message });
    process.exit(1);
  }
}

const config = readConfig();
const logger = createJsonLogger({ level: config.logLevel, context: traceFields, forward: exportLog });
const api = createHttpAgoraApi(config.api);
const channel = createLiveKitCallChannel();
const gateway = createGateway({
  api,
  browser: createChromeMeetingBrowser(config.browser),
  channel,
  logger,
  now: () => Date.now(),
  times: config.times,
  profileRoot: config.profileRoot,
});

const stop = new AbortController();
for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => stop.abort());

logger.info("meeting gateway started", { pollMs: config.pollMs });
// ADR-0144: one meeting per process. A replica asks for a meeting only while it attends none.
while (!stop.signal.aborted) {
  const assignment = await api.claim().catch((error) => {
    logger.warn("meeting not claimed", {
      ...errorFields(error),
      ...(error instanceof AgoraApiError && { status: error.status }),
    });
    return null;
  });
  if (assignment !== null) await gateway.attend(assignment, stop.signal);
  else await sleep(config.pollMs, undefined, { signal: stop.signal }).catch(() => undefined);
}
await channel.close();
logger.info("meeting gateway stopped");
await shutdownTelemetry(TELEMETRY_SHUTDOWN_MS);
process.exit(0);
