import { z } from "zod";

// The only file of the call's voice bridge that reads environment variables. All configuration arrives through them.

const BridgeEnv = z.object({
  /** The API's internal address, where its `/internal/call-bridge` routes are. */
  CALL_BRIDGE_API_URL: z.url({ protocol: /^https?$/ }),
  /** The API's `CALL_BRIDGE_TOKEN`: the same value on both sides (ADR-0140). */
  CALL_BRIDGE_TOKEN: z.string().min(32, { error: "at least 32 characters" }),
  /** The key of the realtime transcription, the same OpenAI key as the Run Worker's. */
  OPENAI_API_KEY: z.string().min(1),
  /** The transcription model; it commits on our turns, with no turn detection of its own. */
  CALL_TRANSCRIPTION_MODEL: z.string().min(1).default("gpt-live-transcribe"),
  /** The languages the calls are spoken in, as ISO 639-1 codes separated by commas. */
  CALL_LANGUAGES: z
    .string()
    .regex(/^[a-z]{2}(,[a-z]{2})*$/, { error: "ISO 639-1 codes separated by commas, like pt,en" })
    .default("pt,en"),
  /** #1217: the agents' voice, a realtime model reading each reply aloud with the same key. */
  CALL_SPEECH_MODEL: z.string().min(1).default("gpt-realtime-2.1-mini"),
  /**
   * #1217: the voices of the agents of a call, separated by commas, in the order they were brought in: two agents in
   * the same call sound different. More agents than voices take them again from the first.
   */
  CALL_SPEECH_VOICES: z
    .string()
    .regex(/^[a-z0-9_-]+(,[a-z0-9_-]+)*$/, { error: "voice names separated by commas, like marin,cedar" })
    .default("marin,cedar"),
  /**
   * #1218 (ADR-0139): `on` gives each agent a speech-to-speech voice session that confirms at once and says the Run's
   * reply; `off`, every reply is said by the pipeline's voice (`CALL_SPEECH_MODEL`).
   */
  CALL_VOICE_SESSION: z.enum(["on", "off"]).default("off"),
  /** #1218: the speech-to-speech model, with client delegation. */
  CALL_VOICE_SESSION_MODEL: z.string().min(1).default("gpt-live-1"),
  /** #1218: the voice sessions' voices, as `CALL_SPEECH_VOICES`: an agent's place in its call picks one. */
  CALL_VOICE_SESSION_VOICES: z
    .string()
    .regex(/^[a-z0-9_-]+(,[a-z0-9_-]+)*$/, { error: "voice names separated by commas, like marin,cedar" })
    .default("marin,cedar"),
  /**
   * #1218: `on` lets the room hear the voice session's own short confirmation ("let me check"), which is not written to
   * the Room's log; `off`, only the Run's reply is heard. On waits for the founder's decision (ADR-0139).
   */
  CALL_VOICE_SESSION_ACKNOWLEDGE: z.enum(["on", "off"]).default("off"),
  /** #1218: how long the model waits before its own confirmation of a delegation; the vendor's default when unset. */
  CALL_VOICE_SESSION_ACK_DELAY_MS: z.coerce.number().int().min(0).max(10_000).optional(),
  /** How often the bridge asks the API which calls are going on: the most an agent waits to enter a new call. */
  CALL_BRIDGE_POLL_MS: z.coerce.number().int().min(250).max(60_000).default(2_000),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
});

export type Env = Record<string, string | undefined>;

export class ConfigError extends Error {
  override name = "ConfigError";
}

export function loadConfig(env: Env = process.env) {
  // A variable set to an empty string counts as missing.
  const present = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined && value !== ""));
  const result = BridgeEnv.safeParse(present);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => {
      const name = String(issue.path[0]);
      return name in present ? `${name} is invalid (${issue.message})` : `${name} is required`;
    });
    throw new ConfigError(`Invalid environment: ${problems.join("; ")}`);
  }
  const parsed = result.data;
  return {
    api: { url: parsed.CALL_BRIDGE_API_URL, token: parsed.CALL_BRIDGE_TOKEN },
    transcription: {
      apiKey: parsed.OPENAI_API_KEY,
      model: parsed.CALL_TRANSCRIPTION_MODEL,
      languages: parsed.CALL_LANGUAGES.split(","),
    },
    speech: {
      apiKey: parsed.OPENAI_API_KEY,
      model: parsed.CALL_SPEECH_MODEL,
      voices: parsed.CALL_SPEECH_VOICES.split(","),
    },
    voiceSession:
      parsed.CALL_VOICE_SESSION === "on"
        ? {
            apiKey: parsed.OPENAI_API_KEY,
            model: parsed.CALL_VOICE_SESSION_MODEL,
            voices: parsed.CALL_VOICE_SESSION_VOICES.split(","),
            acknowledgementDelayMs: parsed.CALL_VOICE_SESSION_ACK_DELAY_MS,
            acknowledge: parsed.CALL_VOICE_SESSION_ACKNOWLEDGE === "on",
          }
        : null,
    pollMs: parsed.CALL_BRIDGE_POLL_MS,
    logLevel: parsed.LOG_LEVEL,
  };
}

/** Read before anything else, by the telemetry's entry: without an OTLP endpoint, nothing starts. */
export function loadTelemetryConfig(env: Env = process.env) {
  const endpoint = env.OTEL_EXPORTER_OTLP_ENDPOINT ?? "";
  return { enabled: endpoint !== "" && env.OTEL_SDK_DISABLED !== "true" };
}
