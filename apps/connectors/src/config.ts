import { z } from "zod";

// The only file of the Connectors that reads environment variables. All configuration arrives through them.

const ms = (fallback: number) => z.coerce.number().int().min(1).max(2_147_483_647).default(fallback);
const token = z.string().min(32, { error: "at least 32 characters" });

const ConnectorsEnv = z
  .object({
    /** ADR-0004: the Connectors' own database, and the only one they know. */
    CONNECTORS_DATABASE_URL: z.string().min(1),
    CONNECTORS_PORT: z.coerce.number().int().min(1).max(65_535).default(3300),
    /** The token the API presents on the internal routes; the API is their only caller. */
    CONNECTORS_API_TOKEN: token,
    /** The Core's internal API, and the Connectors' token in its `CORE_CALLER_TOKENS` (ADR-0042). */
    CONNECTORS_CORE_URL: z.url({ protocol: /^https?$/ }),
    CONNECTORS_CORE_TOKEN: token,
    /** How long one call to the Core may take: it embeds the whole document before it answers. */
    CONNECTORS_CORE_TIMEOUT_MS: ms(120_000),
    /** The object storage of the upsert queue's payloads: the Railway bucket, or the S3 server of compose.yaml. */
    CONNECTORS_S3_ENDPOINT: z.url({ protocol: /^https?$/ }).optional(),
    CONNECTORS_S3_REGION: z.string().min(1).default("us-east-1"),
    CONNECTORS_S3_BUCKET: z.string().min(1),
    CONNECTORS_S3_ACCESS_KEY_ID: z.string().min(1),
    CONNECTORS_S3_SECRET_ACCESS_KEY: z.string().min(1),
    /** The bucket in the path instead of the host name, as a local server needs. */
    CONNECTORS_S3_FORCE_PATH_STYLE: z.enum(["true", "false"]).default("false"),
    /** `host:port` of Temporal: the local development server, or Temporal Cloud's (ADR-0021). */
    TEMPORAL_ADDRESS: z.string().min(1).default("localhost:7233"),
    TEMPORAL_NAMESPACE: z.string().min(1).default("default"),
    /** Temporal Cloud's API key; it turns TLS on. Unset only for the local development server. */
    TEMPORAL_API_KEY: z.string().min(1).optional(),
    // #244: the queue's throttle and retries, starting values to calibrate. The throttle is how many upserts one worker
    // sends to the Core at a time; a failed attempt waits twice as long as the one before, up to the ceiling.
    CONNECTORS_UPSERT_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(4),
    CONNECTORS_UPSERT_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(100).default(10),
    CONNECTORS_UPSERT_RETRY_INITIAL_MS: ms(2_000),
    CONNECTORS_UPSERT_RETRY_MAX_MS: ms(300_000),
    /**
     * #251: the vault of the Connections' credentials (ADR-0043) and the Connectors' token in its
     * `CREDENTIALS_CALLER_TOKENS`. Without them the service starts, and the sources answer as unavailable.
     */
    CONNECTORS_CREDENTIALS_URL: z.url({ protocol: /^https?$/ }).optional(),
    CONNECTORS_CREDENTIALS_TOKEN: token.optional(),
    /**
     * ADR-0159 (#1350): the API's internal address, asked before each document goes to the Core whether the
     * workspace's plan lets it index more, with `CONNECTORS_API_TOKEN`. Without it, nothing is asked and every
     * document goes.
     */
    CONNECTORS_AGORA_API_URL: z.url({ protocol: /^https?$/ }).optional(),
    /** Notion's API, and the version every call asks for: fixed here, changed on purpose (#251). */
    CONNECTORS_NOTION_API_URL: z.url({ protocol: /^https?$/ }).default("https://api.notion.com"),
    CONNECTORS_NOTION_VERSION: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .default("2026-03-11"),
    /** The least time between two calls to Notion of one sync: Notion allows about three a second per Connection. */
    CONNECTORS_NOTION_MIN_INTERVAL_MS: ms(350),
    /**
     * #252: once its initial load ended, a connector asks Notion what changed this often, and sweeps out of the Core
     * what is gone from its selection this often (no webhooks in v1, epic #2). A sweep runs after a cycle.
     */
    CONNECTORS_NOTION_CYCLE_INTERVAL_MS: ms(120_000),
    CONNECTORS_NOTION_SWEEP_INTERVAL_MS: ms(600_000),
    /**
     * #253: Google Drive's API v3 and the Sheets API v4, and the least time between two calls of one sync to each:
     * Drive takes thousands of calls a minute per user, the Sheets API 60 reads.
     */
    CONNECTORS_GOOGLE_DRIVE_API_URL: z.url({ protocol: /^https?$/ }).default("https://www.googleapis.com"),
    CONNECTORS_GOOGLE_SHEETS_API_URL: z.url({ protocol: /^https?$/ }).default("https://sheets.googleapis.com"),
    CONNECTORS_GOOGLE_DRIVE_MIN_INTERVAL_MS: ms(100),
    CONNECTORS_GOOGLE_SHEETS_MIN_INTERVAL_MS: ms(1_000),
    /** #254: once its initial load ended, a Google Drive connector asks Drive what changed this often (no push, #2). */
    CONNECTORS_GOOGLE_DRIVE_CYCLE_INTERVAL_MS: ms(300_000),
    /** How many syncs read their sources at a time, on one worker. */
    CONNECTORS_SYNC_CONCURRENCY: z.coerce.number().int().min(1).max(50).default(2),
    /**
     * #571 (ADR-0085): how many reads of Notion's roots run at a time, on their own worker. A read is a few calls to
     * Notion's search, and each waits for an Owner in "Choose what to sync".
     */
    CONNECTORS_ROOTS_CONCURRENCY: z.coerce.number().int().min(1).max(50).default(2),
    // #317: how a batch of a sync (a read of the source, a look at its changes, a removal from the Core) is retried
    // before the sync shows as delayed and its workflow waits to take the step again: starting values to calibrate.
    CONNECTORS_SYNC_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(100).default(12),
    CONNECTORS_SYNC_RETRY_INITIAL_MS: ms(5_000),
    CONNECTORS_SYNC_RETRY_MAX_MS: ms(600_000),
    LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
    /** In development the service creates its database when it is missing (`bun run --cwd apps/connectors dev`). */
    NODE_ENV: z.string().optional(),
  })
  .refine((env) => env.CONNECTORS_CREDENTIALS_URL === undefined || env.CONNECTORS_CREDENTIALS_TOKEN !== undefined, {
    path: ["CONNECTORS_CREDENTIALS_TOKEN"],
    error: "the vault needs the Connectors' token",
  })
  .refine((env) => env.CONNECTORS_CREDENTIALS_TOKEN === undefined || env.CONNECTORS_CREDENTIALS_URL !== undefined, {
    path: ["CONNECTORS_CREDENTIALS_URL"],
    error: "a token for the vault needs its address",
  })
  .refine((env) => env.CONNECTORS_NOTION_CYCLE_INTERVAL_MS <= env.CONNECTORS_NOTION_SWEEP_INTERVAL_MS, {
    // The sweep follows a cycle: it cannot run more often than the cycles do.
    path: ["CONNECTORS_NOTION_SWEEP_INTERVAL_MS"],
    error: "at least CONNECTORS_NOTION_CYCLE_INTERVAL_MS",
  })
  .refine((env) => env.CONNECTORS_UPSERT_RETRY_INITIAL_MS <= env.CONNECTORS_UPSERT_RETRY_MAX_MS, {
    // Temporal refuses such a policy only when the first workflow starts; the service would take documents it cannot queue.
    path: ["CONNECTORS_UPSERT_RETRY_INITIAL_MS"],
    error: "at most CONNECTORS_UPSERT_RETRY_MAX_MS",
  })
  .refine((env) => env.CONNECTORS_SYNC_RETRY_INITIAL_MS <= env.CONNECTORS_SYNC_RETRY_MAX_MS, {
    path: ["CONNECTORS_SYNC_RETRY_INITIAL_MS"],
    error: "at most CONNECTORS_SYNC_RETRY_MAX_MS",
  });

export type Env = Record<string, string | undefined>;

export class ConfigError extends Error {
  override name = "ConfigError";
}

export function loadConfig(env: Env = process.env) {
  // A variable set to an empty string counts as missing.
  const present = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined && value !== ""));
  const result = ConnectorsEnv.safeParse(present);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => {
      const name = String(issue.path[0]);
      // A rule across variables may fail on a default; the variable is then invalid, not missing.
      return name in present || issue.code === "custom"
        ? `${name} is invalid (${issue.message})`
        : `${name} is required`;
    });
    throw new ConfigError(`Invalid environment: ${problems.join("; ")}`);
  }
  const parsed = result.data;
  return {
    databaseUrl: parsed.CONNECTORS_DATABASE_URL,
    createDatabase: parsed.NODE_ENV === "development",
    port: parsed.CONNECTORS_PORT,
    apiToken: parsed.CONNECTORS_API_TOKEN,
    agoraApi:
      parsed.CONNECTORS_AGORA_API_URL === undefined
        ? undefined
        : { url: parsed.CONNECTORS_AGORA_API_URL, token: parsed.CONNECTORS_API_TOKEN },
    core: {
      url: parsed.CONNECTORS_CORE_URL,
      token: parsed.CONNECTORS_CORE_TOKEN,
      timeoutMs: parsed.CONNECTORS_CORE_TIMEOUT_MS,
    },
    s3: {
      endpoint: parsed.CONNECTORS_S3_ENDPOINT,
      region: parsed.CONNECTORS_S3_REGION,
      bucket: parsed.CONNECTORS_S3_BUCKET,
      accessKeyId: parsed.CONNECTORS_S3_ACCESS_KEY_ID,
      secretAccessKey: parsed.CONNECTORS_S3_SECRET_ACCESS_KEY,
      forcePathStyle: parsed.CONNECTORS_S3_FORCE_PATH_STYLE === "true",
    },
    temporal: {
      address: parsed.TEMPORAL_ADDRESS,
      namespace: parsed.TEMPORAL_NAMESPACE,
      apiKey: parsed.TEMPORAL_API_KEY,
    },
    upsert: {
      concurrency: parsed.CONNECTORS_UPSERT_CONCURRENCY,
      retry: {
        maxAttempts: parsed.CONNECTORS_UPSERT_MAX_ATTEMPTS,
        initialMs: parsed.CONNECTORS_UPSERT_RETRY_INITIAL_MS,
        maxMs: parsed.CONNECTORS_UPSERT_RETRY_MAX_MS,
      },
    },
    credentials:
      parsed.CONNECTORS_CREDENTIALS_URL === undefined || parsed.CONNECTORS_CREDENTIALS_TOKEN === undefined
        ? undefined
        : { url: parsed.CONNECTORS_CREDENTIALS_URL, token: parsed.CONNECTORS_CREDENTIALS_TOKEN },
    notion: {
      url: parsed.CONNECTORS_NOTION_API_URL,
      version: parsed.CONNECTORS_NOTION_VERSION,
      minIntervalMs: parsed.CONNECTORS_NOTION_MIN_INTERVAL_MS,
    },
    drive: {
      driveUrl: parsed.CONNECTORS_GOOGLE_DRIVE_API_URL,
      sheetsUrl: parsed.CONNECTORS_GOOGLE_SHEETS_API_URL,
      minIntervalMs: {
        drive: parsed.CONNECTORS_GOOGLE_DRIVE_MIN_INTERVAL_MS,
        sheets: parsed.CONNECTORS_GOOGLE_SHEETS_MIN_INTERVAL_MS,
      },
    },
    roots: { concurrency: parsed.CONNECTORS_ROOTS_CONCURRENCY },
    sync: {
      concurrency: parsed.CONNECTORS_SYNC_CONCURRENCY,
      retry: {
        maxAttempts: parsed.CONNECTORS_SYNC_MAX_ATTEMPTS,
        initialMs: parsed.CONNECTORS_SYNC_RETRY_INITIAL_MS,
        maxMs: parsed.CONNECTORS_SYNC_RETRY_MAX_MS,
      },
    },
    driveCycleMs: parsed.CONNECTORS_GOOGLE_DRIVE_CYCLE_INTERVAL_MS,
    notionCadence: {
      cycleMs: parsed.CONNECTORS_NOTION_CYCLE_INTERVAL_MS,
      sweepMs: parsed.CONNECTORS_NOTION_SWEEP_INTERVAL_MS,
    },
    logLevel: parsed.LOG_LEVEL,
  };
}

type Config = ReturnType<typeof loadConfig>;

/** How an upsert is retried: the part of the configuration the workflow follows, carried in its input. */
export type UpsertRetry = Config["upsert"]["retry"];

/** #317: how a sync's batches are retried: the part of the configuration its workflow follows, carried in its input. */
export type SyncRetry = Config["sync"]["retry"];

/**
 * Read by the telemetry entry (`instrument.ts`), before the service loads. Without an OTLP endpoint nothing is
 * exported (development and tests); the exporters read the endpoint and the credential themselves (ADR-0033).
 */
export function loadTelemetryConfig(env: Env = process.env) {
  const endpoint = env.OTEL_EXPORTER_OTLP_ENDPOINT ?? "";
  return { enabled: endpoint !== "" && env.OTEL_SDK_DISABLED !== "true" };
}
