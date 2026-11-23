import { setTimeout as sleep } from "node:timers/promises";
import { createJsonLogger } from "@agora/domain/logger";
import { exportLog, shutdownTelemetry, traceFields } from "@agora/telemetry";
import { createHttpAgoraApi } from "./adapters/agora-api/http-agora-api.ts";
import { createLiveKitMediaRoom } from "./adapters/livekit/livekit-media-room.ts";
import { createOpenAiLiveTranscriber } from "./adapters/openai/openai-live-transcriber.ts";
import { createOpenAiLiveVoice } from "./adapters/openai/openai-live-voice.ts";
import { createOpenAiRealtimeSpeech } from "./adapters/openai/openai-realtime-speech.ts";
import { createBridge } from "./bridge.ts";
import { ConfigError, loadConfig } from "./config.ts";

// How long the exit waits for the telemetry to send what is queued; an exporter that is down never holds it longer.
const TELEMETRY_SHUTDOWN_MS = 3_000;

function readConfig() {
  try {
    return loadConfig();
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    // The service does not start without valid configuration; the message names the variable.
    createJsonLogger().error("call bridge refused to start", { reason: error.message });
    process.exit(1);
  }
}

const config = readConfig();
const logger = createJsonLogger({ level: config.logLevel, context: traceFields, forward: exportLog });
const media = createLiveKitMediaRoom();
const bridge = createBridge({
  api: createHttpAgoraApi(config.api),
  media,
  transcriber: createOpenAiLiveTranscriber(config.transcription),
  speech: createOpenAiRealtimeSpeech(config.speech),
  voice: config.voiceSession === null ? null : createOpenAiLiveVoice(config.voiceSession),
  acknowledge: config.voiceSession?.acknowledge ?? false,
  logger,
  now: () => Date.now(),
});

const stop = new AbortController();
for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => stop.abort());

logger.info("call bridge started", {
  pollMs: config.pollMs,
  model: config.transcription.model,
  speechModel: config.speech.model,
  voiceSessionModel: config.voiceSession?.model ?? null,
});
try {
  while (!stop.signal.aborted) {
    await bridge.reconcile();
    await sleep(config.pollMs, undefined, { signal: stop.signal }).catch(() => undefined);
  }
} finally {
  // The agents leave every call before the process does: the media server sees them go at once, not at its timeout.
  await bridge.stop();
  await media.close();
  logger.info("call bridge stopped");
  await shutdownTelemetry(TELEMETRY_SHUTDOWN_MS);
}
process.exit(0);
