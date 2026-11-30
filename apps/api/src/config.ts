import { z } from "zod";

// The only API file that reads environment variables. All configuration arrives through them.
/** #1339: a billing multiplier, from 1 to 10 with up to two decimals, as the Run Worker reads it (ADR-0145). */
const billingMultiplier = z
  .string()
  .regex(/^\d+(\.\d{1,2})?$/, "a number from 1 to 10")
  .transform(Number)
  .refine((value) => value >= 1 && value <= 10, "a number from 1 to 10");

const DatabaseEnv = z.object({
  /** URL of the API database. Each service has its own database and its own variable. */
  API_DATABASE_URL: z.string().min(1),
});

const ApiEnv = DatabaseEnv.extend({
  SUBSCRIPTION_PROVIDERS: z
    .string()
    .default("")
    .transform((value) =>
      value
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean),
    )
    .pipe(z.array(z.enum(["openai-codex", "anthropic"]))),
  /**
   * #646: the OpenAI models the run worker's key may call, separated by commas; the form offers only these. Unset, all
   * of the catalog's.
   */
  OPENAI_MODELS: z
    .string()
    .optional()
    .transform((value) =>
      value
        ?.split(",")
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  SUBSCRIPTION_WORKSPACE_IDS: z
    .string()
    .default("")
    .transform((value) =>
      value
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  REDIS_URL: z.string().min(1),
  /** "::" accepts IPv6 and, on a dual-stack host, IPv4 too: private networks may resolve the API to either. */
  HOST: z.union([z.ipv4(), z.ipv6()]).default("::"),
  /** 0 lets the system pick a free port, which the line "api listening" reports; only in development (#367). */
  PORT: z.coerce.number().int().min(0).max(65_535).default(3000),
  SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(1).max(2_147_483_647).default(10_000),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  /** Signs the session cookies and encrypts the provider tokens (ADR-0020). Generate: openssl rand -base64 32 */
  BETTER_AUTH_SECRET: z.string().min(32),
  /** The login routes as the browser and Google and Microsoft see them: the web origin plus /api/auth. */
  BETTER_AUTH_URL: z.url({ protocol: /^https?$/ }),
  GOOGLE_CLIENT_ID: z.string().min(1),
  GOOGLE_CLIENT_SECRET: z.string().min(1),
  MICROSOFT_CLIENT_ID: z.string().min(1),
  MICROSOFT_CLIENT_SECRET: z.string().min(1),
  NODE_ENV: z.enum(["development", "test", "production"]).default("production"),
  LOG_ERROR_STACK_FULL: z.enum(["true", "false"]).default("false"),
  /** Where runs are launched (#18): `host:port` of Temporal; the connection opens on the first launch. */
  TEMPORAL_ADDRESS: z.string().min(1).default("localhost:7233"),
  TEMPORAL_NAMESPACE: z.string().min(1).default("default"),
  /** Temporal Cloud's API key; it turns TLS on. Unset only for the local development server. */
  TEMPORAL_API_KEY: z.string().min(1).optional(),
  /**
   * #1214 (ADR-0138): the media server of the calls inside a Room (LiveKit Cloud for now, our own server later): where
   * the clients connect (`wss://…`), and the API key and secret that open rooms, sign the join tokens and verify its
   * webhooks. All three or none; without them, the routes of calls answer 404.
   */
  /**
   * #1225 (ADR-0141): the LLM gateway and Agora's key in it. With both, the catalog is the models the gateway has;
   * with neither, OpenAI's, called directly.
   */
  LLM_GATEWAY_URL: z.url({ protocol: /^https?$/ }).optional(),
  LLM_GATEWAY_API_KEY: z.string().min(1).optional(),
  LIVEKIT_URL: z.url().optional(),
  LIVEKIT_API_KEY: z.string().min(1).optional(),
  LIVEKIT_API_SECRET: z.string().min(1).optional(),
  /**
   * #1216 (ADR-0140): the token the call's voice bridge sends on the API's internal routes, of at least 32 characters,
   * the same as the bridge's. Only with the call media; without it, the bridge's routes answer 404 and the agents of a
   * call inside a Room stay out of it.
   */
  CALL_BRIDGE_TOKEN: z.string().min(32).optional(),
  /**
   * #1243 (ADR-0144): the token the meeting gateway sends on the API's internal routes, of at least 32 characters, the
   * same as the gateway's. Only with the call media; without it, a call with a meeting link and the gateway's routes
   * answer 404.
   */
  MEETING_GATEWAY_TOKEN: z.string().min(32).optional(),
  /**
   * ADR-0150: Stripe, which charges for the paid plans: the secret key, the secret its webhooks are signed with, and
   * the price of each paid plan (`price_…`, from `bun run ops:payments prices`). All five or none; without them the
   * checkout and the payment webhooks answer 404.
   */
  STRIPE_SECRET_KEY: z
    .string()
    // #1333: test mode only in this slice; a live key is refused until the founder decides to charge for real.
    .regex(/^(sk|rk)_test_/, { error: "only a Stripe test key (sk_test_… or rk_test_…) for now" })
    .optional(),
  STRIPE_WEBHOOK_SECRET: z.string().min(1).optional(),
  STRIPE_PRICE_STARTER: z.string().startsWith("price_").optional(),
  STRIPE_PRICE_GROWTH: z.string().startsWith("price_").optional(),
  STRIPE_PRICE_SCALE: z.string().startsWith("price_").optional(),
  /** #1412: the fake Stripe of the end-to-end stack, in place of Stripe's API; never in production. */
  STRIPE_API_URL: z.url().optional(),
  /**
   * #1043 (F8): calendar invites by email. The domain of the agents' invite addresses, and the secret the email
   * worker signs each invite with. Both or none; without them the invite route answers 404.
   */
  CALENDAR_INVITE_DOMAIN: z.string().min(3).optional(),
  CALENDAR_INVITE_SECRET: z.string().min(32).optional(),
  /**
   * How long after an Owner's recorded opening of a Room they are not in another reading of it records nothing (#21):
   * reconnections, reloads and pages of history of the same reading session. 30 minutes by default.
   */
  OWNER_OPENING_WINDOW_MS: z.coerce
    .number()
    .int()
    .min(1)
    .default(30 * 60_000),
  /**
   * #1332 (ADR-0151): `on`, a Run is refused or stopped when its workspace runs out of credits; `off` (the default), every
   * use is still debited, in shadow, and nothing is refused. Turning it on in staging is the founder's decision.
   */
  BILLING_ENFORCEMENT: z.enum(["off", "on"]).default("off"),
  /** #1332 (ADR-0151): the credits a Run holds from its admission to its end: about a typical call (discovery §3.3). */
  BILLING_RUN_RESERVE_CREDITS: z.coerce.number().int().min(1).max(1_000).default(5),
  /**
   * #1370 (ADR-0165): how many minutes a call inside a Room keeps its agents, with the switch on, when no one is heard
   * in it; then they leave and the Room says why.
   */
  BILLING_CALL_IDLE_MINUTES: z.coerce.number().int().min(1).max(180).default(10),
  /**
   * #1339 (ADR-0145, ADR-0155): the billing multiplier over what a call's minute costs Agora, 3 to start, as the Run
   * Worker's; the voice one counts the call's transcription, voice and sessions, the meeting one the meeting gateway.
   */
  BILLING_MULTIPLIER: billingMultiplier.default(3),
  /** #1348 (ADR-0156): the text uses' multiplier, as the Run Worker's, that estimates a Run from before the usage events. */
  BILLING_MULTIPLIER_TEXT: billingMultiplier.optional(),
  BILLING_MULTIPLIER_VOICE: billingMultiplier.optional(),
  BILLING_MULTIPLIER_MEETING: billingMultiplier.optional(),
  /** #383 (P1 of epic #4): a message that mentions more agents than this is refused whole (`too_many_agents`). */
  MESSAGE_MAX_AGENTS: z.coerce.number().int().min(1).max(100).default(3),
  /**
   * #383 (P1 of epic #4): how many requests may wait queued for one agent in a Room; a message that would add one more
   * is refused whole (`agent_queue_full`).
   */
  AGENT_MAX_QUEUED_RUNS: z.coerce.number().int().min(1).max(1_000).default(5),
  /**
   * #1074 (ADR-0127): `invite`, the launch's, lets only who holds a sign-up invite create a workspace; `open` lets
   * anyone signed in, as before. Changing it needs no code.
   */
  SIGN_UP: z.enum(["invite", "open"]).default("invite"),
  /** #1413 (ADR-0173): with open sign-up, the workspaces one network address (`X-Real-IP`) may try to create a day. */
  SIGN_UP_DAILY_LIMIT_PER_IP: z.coerce.number().int().min(0).default(5),
  /** #1413 (ADR-0173): with open sign-up, the workspaces all addresses together may try to create a day. */
  SIGN_UP_DAILY_LIMIT: z.coerce.number().int().min(0).default(200),
  /** Signing in as a sample person without Google or Microsoft (#133). Never in production: see the refinement. */
  DEV_SIGN_IN: z.enum(["true", "false"]).default("false"),
  /** Sends the invite and sign-in emails through Resend (#134). Without it, outside production, they are only logged. */
  RESEND_API_KEY: z.string().min(1).optional(),
  /** The sender, `Name <address>` or a bare address, on a domain verified in Resend. */
  RESEND_FROM: z
    .string()
    .regex(/^(?:[^<>]+ <[^<>@\s]+@[^<>@\s]+\.[^<>@\s]+>|[^<>@\s]+@[^<>@\s]+\.[^<>@\s]+)$/, "not an email sender")
    .optional(),
  /**
   * #1232: the Agora team's address the people's feedback from the profile menu is emailed to, through Resend. Unset,
   * the feedback routes answer 404 and the web offers no "Send feedback".
   */
  FEEDBACK_EMAIL_TO: z.email().optional(),
  /**
   * ADR-0124: the VAPID key pair (base64url, as `web-push generate-vapid-keys` prints it) and the contact the push
   * services see, `mailto:` or `https:`. Without them no browser notification is sent; in development, a fixed pair is
   * derived instead, the same in the API and the Run Worker. The Run Worker needs the same three.
   */
  VAPID_PUBLIC_KEY: z
    .string()
    .regex(/^[A-Za-z0-9_-]{80,100}$/, "not a VAPID public key")
    .optional(),
  VAPID_PRIVATE_KEY: z
    .string()
    .regex(/^[A-Za-z0-9_-]{40,50}$/, "not a VAPID private key")
    .optional(),
  VAPID_SUBJECT: z
    .string()
    .regex(/^(mailto:\S+@\S+|https:\/\/\S+)$/, "a mailto: or https: contact")
    .default("mailto:support@agora.localhost"),
  /**
   * The Core's internal address and this service's token for it (#245, ADR-0042): the Library browses its data sources
   * and checks the items of a Collection there. Without them the API starts, and the Library's routes fail.
   */
  CORE_URL: z.url({ protocol: /^https?$/ }).optional(),
  /** One of the Core's CORE_CALLER_TOKENS, the one named `api`; the Core requires at least 32 characters. */
  CORE_API_TOKEN: z.string().min(32).optional(),
  /**
   * The Connectors' internal address and the token they take from the API (#246, ADR-0044): the files sent to the
   * Library go there. Without them the API starts, and sending or listing files fails.
   */
  CONNECTORS_URL: z.url({ protocol: /^https?$/ }).optional(),
  /** The Connectors' CONNECTORS_API_TOKEN, of at least 32 characters. */
  CONNECTORS_API_TOKEN: z.string().min(32).optional(),
  /**
   * The vault's internal address and the API's token for it (#247, ADR-0043): it builds the provider's authorization
   * address and exchanges the code of a source an Owner connects. Without them the API starts, and connecting fails.
   */
  CREDENTIALS_URL: z.url({ protocol: /^https?$/ }).optional(),
  /** One of the vault's CREDENTIALS_CALLER_TOKENS, the one named `api`; the vault requires at least 32 characters. */
  CREDENTIALS_API_TOKEN: z.string().min(32).optional(),
  /** The largest file the Library takes, in bytes: 50 MB by default (#2, "Decisões já tomadas"). */
  LIBRARY_UPLOAD_MAX_BYTES: z.coerce
    .number()
    .int()
    .min(1)
    .default(50 * 1024 * 1024),
  /** The types of file the Library takes, separated by commas (#2, D2): all of them unless a type is held back. */
  LIBRARY_UPLOAD_TYPES: z
    .string()
    .default("md,txt,pdf,docx,pptx,csv")
    .transform((value) => value.split(",").map((kind) => kind.trim()))
    .pipe(z.array(z.enum(["md", "txt", "pdf", "docx", "pptx", "csv"])).min(1)),
  /**
   * #382 (ADR-0063): the hosts of Tools' MCP servers the API may call over plain HTTP on a private address, `host:port`
   * as in the address, separated by commas: the fake Linear of development. None by default, and none in production,
   * where every Tool's server is `https` on a public address.
   */
  TOOL_SERVER_ALLOWED_HOSTS: z
    .string()
    .default("")
    .transform((value) =>
      value
        .split(",")
        .map((host) => host.trim())
        .filter((host) => host !== ""),
    ),
  /**
   * #642 (ADR-0077): the OAuth clients the catalog of Tools registered ahead of time with an MCP server's authorization
   * server, as JSON: `[{ serverUrl, clientId, clientSecret, tokenEndpointAuthMethod, issuer }]`. The client of a server
   * listed goes with every authorization at it. None by default: the vault registers a dynamic client.
   */
  TOOL_CATALOG_CLIENTS: z
    .string()
    .default("[]")
    .transform((value, context) => {
      try {
        const parsed: unknown = JSON.parse(value);
        return parsed;
      } catch {
        context.addIssue({ code: "custom", message: "TOOL_CATALOG_CLIENTS is not JSON" });
        return z.NEVER;
      }
    })
    .pipe(
      z.array(
        z.strictObject({
          serverUrl: z.url(),
          clientId: z.string().min(1),
          clientSecret: z.string().min(1).nullable().default(null),
          tokenEndpointAuthMethod: z.enum(["none", "client_secret_basic", "client_secret_post"]),
          issuer: z.url(),
        }),
      ),
    ),
})
  .refine((env) => env.LOG_ERROR_STACK_FULL !== "true" || env.NODE_ENV === "development", {
    path: ["LOG_ERROR_STACK_FULL"],
    message: "Full error stacks require NODE_ENV=development",
  })
  // A test that starts the API as a process lets it take a free port instead of picking one that another process can
  // take first (#367). A server elsewhere listens where its platform routes to.
  .refine((env) => env.PORT !== 0 || env.NODE_ENV === "development", {
    path: ["PORT"],
    message: "PORT=0 requires NODE_ENV=development",
  })
  .refine((env) => env.STRIPE_API_URL === undefined || env.NODE_ENV !== "production", {
    path: ["STRIPE_API_URL"],
    message: "another Stripe address is for the end-to-end tests only",
  })
  .refine((env) => env.TOOL_SERVER_ALLOWED_HOSTS.length === 0 || env.NODE_ENV !== "production", {
    path: ["TOOL_SERVER_ALLOWED_HOSTS"],
    message: "a host that skips the defence against SSRF is for development and the tests only",
  })
  // NODE_ENV defaults to production, so an image or a server that forgets it refuses too.
  // #1413 (ADR-0173): a stranger's workspace starts on the Trial; only enforcement stops its Runs when the credits end.
  .refine((env) => env.SIGN_UP !== "open" || env.BILLING_ENFORCEMENT === "on", {
    path: ["SIGN_UP"],
    message: "Open sign-up requires BILLING_ENFORCEMENT=on, here and on the run worker",
  })
  .refine((env) => env.DEV_SIGN_IN !== "true" || env.NODE_ENV === "development", {
    path: ["DEV_SIGN_IN"],
    message: "Signing in without a provider requires NODE_ENV=development; it never runs in production",
  })
  // Without it production would answer every invite with "email not sent" and nobody could sign in by email.
  .refine((env) => env.RESEND_API_KEY !== undefined || env.NODE_ENV !== "production", {
    path: ["RESEND_API_KEY"],
    message: "in production the emails are sent through Resend",
  })
  .refine((env) => (env.VAPID_PUBLIC_KEY === undefined) === (env.VAPID_PRIVATE_KEY === undefined), {
    path: ["VAPID_PRIVATE_KEY"],
    message: "the VAPID keys go in pairs: set both or neither",
  })
  .refine(
    (env) =>
      new Set([env.LIVEKIT_URL, env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET].map((v) => v === undefined)).size === 1,
    {
      path: ["LIVEKIT_API_KEY"],
      message: "the call media needs LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET, or none of them",
    },
  )
  .refine(
    (env) =>
      new Set(
        [
          env.STRIPE_SECRET_KEY,
          env.STRIPE_WEBHOOK_SECRET,
          env.STRIPE_PRICE_STARTER,
          env.STRIPE_PRICE_GROWTH,
          env.STRIPE_PRICE_SCALE,
        ].map((v) => v === undefined),
      ).size === 1,
    {
      path: ["STRIPE_SECRET_KEY"],
      message:
        "the payments need STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_PRICE_STARTER, STRIPE_PRICE_GROWTH and STRIPE_PRICE_SCALE, or none of them",
    },
  )
  .refine((env) => (env.LLM_GATEWAY_URL === undefined) === (env.LLM_GATEWAY_API_KEY === undefined), {
    path: ["LLM_GATEWAY_API_KEY"],
    message: "the LLM gateway needs LLM_GATEWAY_URL and LLM_GATEWAY_API_KEY, or neither",
  })
  .refine((env) => env.CALL_BRIDGE_TOKEN === undefined || env.LIVEKIT_URL !== undefined, {
    path: ["CALL_BRIDGE_TOKEN"],
    message: "the call's voice bridge needs the call media (LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET)",
  })
  .refine((env) => env.MEETING_GATEWAY_TOKEN === undefined || env.LIVEKIT_URL !== undefined, {
    path: ["MEETING_GATEWAY_TOKEN"],
    message: "the meeting gateway needs the call media (LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET)",
  })
  .refine((env) => env.RESEND_FROM !== undefined || env.RESEND_API_KEY === undefined, {
    path: ["RESEND_FROM"],
    message: "Resend needs a sender",
  })
  .refine((env) => env.CORE_API_TOKEN !== undefined || env.CORE_URL === undefined, {
    path: ["CORE_API_TOKEN"],
    message: "the Core needs the token of the API",
  })
  .refine((env) => env.CORE_URL !== undefined || env.CORE_API_TOKEN === undefined, {
    path: ["CORE_URL"],
    message: "a token for the Core needs its address",
  })
  .refine((env) => env.CONNECTORS_API_TOKEN !== undefined || env.CONNECTORS_URL === undefined, {
    path: ["CONNECTORS_API_TOKEN"],
    message: "the Connectors need the token of the API",
  })
  .refine((env) => env.CONNECTORS_URL !== undefined || env.CONNECTORS_API_TOKEN === undefined, {
    path: ["CONNECTORS_URL"],
    message: "a token for the Connectors needs their address",
  })
  .refine((env) => env.CREDENTIALS_API_TOKEN !== undefined || env.CREDENTIALS_URL === undefined, {
    path: ["CREDENTIALS_API_TOKEN"],
    message: "the vault needs the token of the API",
  })
  .refine((env) => env.CREDENTIALS_URL !== undefined || env.CREDENTIALS_API_TOKEN === undefined, {
    path: ["CREDENTIALS_URL"],
    message: "a token for the vault needs its address",
  });

const MigrateEnv = DatabaseEnv.extend({
  /** Only the container image sets it: there the migrations do not sit next to the source code. */
  MIGRATIONS_DIR: z.string().min(1).optional(),
});

export type Env = Record<string, string | undefined>;

export class ConfigError extends Error {
  override name = "ConfigError";
}

function parseEnv<S extends z.ZodType>(schema: S, env: Env): z.infer<S> {
  // A variable set to an empty string counts as missing.
  const present = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined && value !== ""));
  const result = schema.safeParse(present);
  if (result.success) return result.data;

  const problems = result.error.issues.map((issue) => {
    const name = String(issue.path[0]);
    if (name in present) return `${name} is invalid (${issue.message})`;
    // A refinement says when a variable that is optional elsewhere is required.
    return issue.code === "custom" ? `${name} is required (${issue.message})` : `${name} is required`;
  });
  throw new ConfigError(`Invalid environment: ${problems.join("; ")}`);
}

export function loadConfig(env: Env = process.env) {
  const parsed = parseEnv(ApiEnv, env);
  return {
    host: parsed.HOST,
    port: parsed.PORT,
    shutdownTimeoutMs: parsed.SHUTDOWN_TIMEOUT_MS,
    logLevel: parsed.LOG_LEVEL,
    databaseUrl: parsed.API_DATABASE_URL,
    openAiModels: parsed.OPENAI_MODELS,
    ...(parsed.LLM_GATEWAY_URL &&
      parsed.LLM_GATEWAY_API_KEY && {
        llmGateway: { url: parsed.LLM_GATEWAY_URL, apiKey: parsed.LLM_GATEWAY_API_KEY },
      }),
    ...(parsed.SUBSCRIPTION_PROVIDERS.length && {
      subscriptions: {
        providers: parsed.SUBSCRIPTION_PROVIDERS,
        workspaceIds: parsed.SUBSCRIPTION_WORKSPACE_IDS,
      },
    }),
    redisUrl: parsed.REDIS_URL,
    auth: {
      secret: parsed.BETTER_AUTH_SECRET,
      baseUrl: parsed.BETTER_AUTH_URL,
      google: { clientId: parsed.GOOGLE_CLIENT_ID, clientSecret: parsed.GOOGLE_CLIENT_SECRET },
      microsoft: { clientId: parsed.MICROSOFT_CLIENT_ID, clientSecret: parsed.MICROSOFT_CLIENT_SECRET },
    },
    temporal: {
      address: parsed.TEMPORAL_ADDRESS,
      namespace: parsed.TEMPORAL_NAMESPACE,
      apiKey: parsed.TEMPORAL_API_KEY,
    },
    fullErrorStack: parsed.LOG_ERROR_STACK_FULL === "true",
    devSignIn: parsed.DEV_SIGN_IN === "true",
    signUp: parsed.SIGN_UP,
    signUpLimits: { perIpPerDay: parsed.SIGN_UP_DAILY_LIMIT_PER_IP, perDay: parsed.SIGN_UP_DAILY_LIMIT },
    ownerOpeningWindowMs: parsed.OWNER_OPENING_WINDOW_MS,
    // ADR-0151: 1 credit is 1,000 millicredits (ADR-0146).
    billingEnforcement: {
      enforcement: parsed.BILLING_ENFORCEMENT,
      runReserveMillicredits: parsed.BILLING_RUN_RESERVE_CREDITS * 1_000,
      callIdleMs: parsed.BILLING_CALL_IDLE_MINUTES * 60_000,
      multiplier: parsed.BILLING_MULTIPLIER_TEXT ?? parsed.BILLING_MULTIPLIER,
      multipliers: {
        voice: parsed.BILLING_MULTIPLIER_VOICE ?? parsed.BILLING_MULTIPLIER,
        meeting: parsed.BILLING_MULTIPLIER_MEETING ?? parsed.BILLING_MULTIPLIER,
      },
    },
    agentRequestCaps: {
      messageMaxAgents: parsed.MESSAGE_MAX_AGENTS,
      agentMaxQueuedRuns: parsed.AGENT_MAX_QUEUED_RUNS,
    },
    // The refinements make RESEND_FROM present whenever the key is.
    // The refinements make both present, or both absent.
    core: parsed.CORE_URL && parsed.CORE_API_TOKEN ? { url: parsed.CORE_URL, token: parsed.CORE_API_TOKEN } : undefined,
    connectors:
      parsed.CONNECTORS_URL && parsed.CONNECTORS_API_TOKEN
        ? { url: parsed.CONNECTORS_URL, token: parsed.CONNECTORS_API_TOKEN }
        : undefined,
    credentials:
      parsed.CREDENTIALS_URL && parsed.CREDENTIALS_API_TOKEN
        ? { url: parsed.CREDENTIALS_URL, token: parsed.CREDENTIALS_API_TOKEN }
        : undefined,
    libraryUpload: { maxBytes: parsed.LIBRARY_UPLOAD_MAX_BYTES, kinds: parsed.LIBRARY_UPLOAD_TYPES },
    toolServerAllowedHosts: parsed.TOOL_SERVER_ALLOWED_HOSTS,
    toolCatalogClients: parsed.TOOL_CATALOG_CLIENTS.map(({ serverUrl, ...client }) => ({ serverUrl, client })),
    resend:
      parsed.RESEND_API_KEY && parsed.RESEND_FROM
        ? { apiKey: parsed.RESEND_API_KEY, from: parsed.RESEND_FROM }
        : undefined,
    feedbackEmailTo: parsed.FEEDBACK_EMAIL_TO,
    calendarInvites:
      parsed.CALENDAR_INVITE_DOMAIN && parsed.CALENDAR_INVITE_SECRET
        ? { domain: parsed.CALENDAR_INVITE_DOMAIN, secret: parsed.CALENDAR_INVITE_SECRET }
        : undefined,
    callMedia:
      parsed.LIVEKIT_URL && parsed.LIVEKIT_API_KEY && parsed.LIVEKIT_API_SECRET
        ? { url: parsed.LIVEKIT_URL, apiKey: parsed.LIVEKIT_API_KEY, apiSecret: parsed.LIVEKIT_API_SECRET }
        : undefined,
    callBridgeToken: parsed.CALL_BRIDGE_TOKEN,
    meetingGatewayToken: parsed.MEETING_GATEWAY_TOKEN,
    payments:
      parsed.STRIPE_SECRET_KEY &&
      parsed.STRIPE_WEBHOOK_SECRET &&
      parsed.STRIPE_PRICE_STARTER &&
      parsed.STRIPE_PRICE_GROWTH &&
      parsed.STRIPE_PRICE_SCALE
        ? {
            secretKey: parsed.STRIPE_SECRET_KEY,
            webhookSecret: parsed.STRIPE_WEBHOOK_SECRET,
            prices: {
              starter: parsed.STRIPE_PRICE_STARTER,
              growth: parsed.STRIPE_PRICE_GROWTH,
              scale: parsed.STRIPE_PRICE_SCALE,
            },
            ...(parsed.STRIPE_API_URL && { baseUrl: parsed.STRIPE_API_URL }),
          }
        : undefined,
    // ADR-0124: "development" asks for the derived pair, only there; elsewhere, no keys means no notifications.
    vapid:
      parsed.VAPID_PUBLIC_KEY && parsed.VAPID_PRIVATE_KEY
        ? { publicKey: parsed.VAPID_PUBLIC_KEY, privateKey: parsed.VAPID_PRIVATE_KEY, subject: parsed.VAPID_SUBJECT }
        : parsed.NODE_ENV === "development"
          ? ("development" as const)
          : undefined,
  };
}

/** Asks the migrations command to create a missing database. Only the development flow passes it (#28). */
const CREATE_DATABASE_FLAG = "--create-database";

/** The migrations command only needs to know where the database is, and whether it may create it. */
export function loadMigrateConfig(env: Env = process.env, args: readonly string[] = process.argv.slice(2)) {
  const unknown = args.filter((arg) => arg !== CREATE_DATABASE_FLAG);
  if (unknown.length > 0) {
    throw new ConfigError(`Unknown argument: ${unknown.join(" ")}. The only one accepted is ${CREATE_DATABASE_FLAG}`);
  }
  const parsed = parseEnv(MigrateEnv, env);
  return {
    databaseUrl: parsed.API_DATABASE_URL,
    migrationsDir: parsed.MIGRATIONS_DIR,
    createDatabase: args.includes(CREATE_DATABASE_FLAG),
  };
}

/**
 * Read by the telemetry entry (`instrument.ts`), before the API loads. Without an OTLP endpoint nothing is exported
 * (development and tests); the exporters read the endpoint and the credential themselves, from the standard variables.
 */
export function loadTelemetryConfig(env: Env = process.env) {
  const endpoint = env.OTEL_EXPORTER_OTLP_ENDPOINT ?? "";
  return { enabled: endpoint !== "" && env.OTEL_SDK_DISABLED !== "true" };
}

/**
 * ADR-0150: the operator's command for the plans' prices in Stripe needs only the secret key, and only a test one
 * (`sk_test_…` or `rk_test_…`): this slice creates nothing in Stripe's live mode.
 */
const PaymentsCommandEnv = z.object({
  STRIPE_SECRET_KEY: z
    .string()
    .regex(/^(sk|rk)_test_/, { error: "the prices command takes only a Stripe test key (sk_test_… or rk_test_…)" }),
});

export function loadPaymentsCommandConfig(env: Env = process.env) {
  return { secretKey: parseEnv(PaymentsCommandEnv, env).STRIPE_SECRET_KEY };
}
