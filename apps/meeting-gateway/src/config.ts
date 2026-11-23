import { tmpdir } from "node:os";
import { z } from "zod";

// The only file of the meeting gateway that reads environment variables. All configuration arrives through them.

const GatewayEnv = z.object({
  /** The API's internal address, where its `/internal/meeting-gateway` routes are. */
  MEETING_GATEWAY_API_URL: z.url({ protocol: /^https?$/ }),
  /** The API's `MEETING_GATEWAY_TOKEN`: the same value on both sides (ADR-0144). */
  MEETING_GATEWAY_TOKEN: z.string().min(32, { error: "at least 32 characters" }),
  /** The browser to run; without it, the Google Chrome installed as Playwright's `chrome` channel. */
  MEETING_GATEWAY_CHROME_PATH: z.string().min(1).optional(),
  /**
   * Runs the browser without its sandbox, as Chrome needs in a container with no user namespaces (the spike #1229 had
   * to, on the standard Docker). Each meeting is still one browser with a profile of its own, deleted at its end.
   */
  MEETING_GATEWAY_CHROME_NO_SANDBOX: z.enum(["true", "false"]).default("false"),
  /** Where each meeting's browser profile is made, and deleted at its end. */
  MEETING_GATEWAY_PROFILE_DIR: z.string().min(1).default(tmpdir()),
  /** How often a free gateway asks the API for a meeting: the most a meeting waits for a free gateway to notice it. */
  MEETING_GATEWAY_POLL_MS: z.coerce.number().int().min(250).max(60_000).default(2_000),
  /** The longest a meeting is attended, in minutes. */
  MEETING_GATEWAY_MAX_MINUTES: z.coerce
    .number()
    .int()
    .min(1)
    .max(24 * 60)
    .default(180),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
});

export type Env = Record<string, string | undefined>;

export class ConfigError extends Error {
  override name = "ConfigError";
}

/** #1243: the host has up to 10 minutes to let the guest in. */
const LOBBY_MS = 10 * 60_000;
/** The gateway tells the API where it is this often; the API takes one quiet for a minute as gone. */
const REPORT_MS = 5_000;
/** How long the guest stays with only bots, or no one, before it leaves. */
const ALONE_MS = 60_000;

export function loadConfig(env: Env = process.env) {
  // A variable set to an empty string counts as missing.
  const present = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined && value !== ""));
  const result = GatewayEnv.safeParse(present);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => {
      const name = String(issue.path[0]);
      return name in present ? `${name} is invalid (${issue.message})` : `${name} is required`;
    });
    throw new ConfigError(`Invalid environment: ${problems.join("; ")}`);
  }
  const parsed = result.data;
  return {
    api: { url: parsed.MEETING_GATEWAY_API_URL, token: parsed.MEETING_GATEWAY_TOKEN },
    browser: {
      ...(parsed.MEETING_GATEWAY_CHROME_PATH && { executablePath: parsed.MEETING_GATEWAY_CHROME_PATH }),
      noSandbox: parsed.MEETING_GATEWAY_CHROME_NO_SANDBOX === "true",
    },
    profileRoot: parsed.MEETING_GATEWAY_PROFILE_DIR,
    pollMs: parsed.MEETING_GATEWAY_POLL_MS,
    times: {
      lobbyMs: LOBBY_MS,
      maxMs: parsed.MEETING_GATEWAY_MAX_MINUTES * 60_000,
      reportMs: REPORT_MS,
      aloneMs: ALONE_MS,
    },
    logLevel: parsed.LOG_LEVEL,
  };
}

/** Read before anything else, by the telemetry's entry: without an OTLP endpoint, nothing starts. */
export function loadTelemetryConfig(env: Env = process.env) {
  const endpoint = env.OTEL_EXPORTER_OTLP_ENDPOINT ?? "";
  return { enabled: endpoint !== "" && env.OTEL_SDK_DISABLED !== "true" };
}
