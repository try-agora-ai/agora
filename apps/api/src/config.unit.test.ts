import { expect, it } from "vitest";
import {
  ConfigError,
  loadConfig,
  loadMigrateConfig,
  loadPaymentsCommandConfig,
  loadTelemetryConfig,
} from "./config.ts";

const valid = {
  API_DATABASE_URL: "postgres://user:pass@db.internal:5432/agora_api",
  REDIS_URL: "redis://cache.internal:6379",
  BETTER_AUTH_SECRET: "a-secret-of-at-least-thirty-two-characters",
  BETTER_AUTH_URL: "https://app.example.com/api/auth",
  GOOGLE_CLIENT_ID: "google-id",
  GOOGLE_CLIENT_SECRET: "google-secret",
  MICROSOFT_CLIENT_ID: "microsoft-id",
  MICROSOFT_CLIENT_SECRET: "microsoft-secret",
  // Production, the default NODE_ENV, sends the emails through Resend and requires both (#134).
  RESEND_API_KEY: "re_config_test_key",
  RESEND_FROM: "Ágora <no-reply@tryagora.ai>",
};

// fails if: API flags carry OAuth tokens, or provider/workspace lists lose trimming, filtering or defaults
it("configures catalog providers without accepting OAuth credentials", () => {
  const config = loadConfig({
    ...valid,
    SUBSCRIPTION_PROVIDERS: " openai-codex, anthropic, ",
    SUBSCRIPTION_WORKSPACE_IDS: " first, second, ",
    CODEX_OAUTH_CREDENTIAL: "secret-canary",
    ANTHROPIC_OAUTH_CREDENTIAL: "secret-canary",
  });
  expect(config.subscriptions).toEqual({ providers: ["openai-codex", "anthropic"], workspaceIds: ["first", "second"] });
  expect(JSON.stringify(config)).not.toContain("secret-canary");
  expect(loadConfig({ ...valid, SUBSCRIPTION_PROVIDERS: "anthropic" }).subscriptions).toEqual({
    providers: ["anthropic"],
    workspaceIds: [],
  });
  expect(loadConfig({ ...valid, CODEX_OAUTH_CREDENTIAL: "secret-canary" }).subscriptions).toBeUndefined();
  expect(() => loadConfig({ ...valid, SUBSCRIPTION_PROVIDERS: "unknown" })).toThrow("SUBSCRIPTION_PROVIDERS");
});

/** `valid` without Resend: what development and the tests run with. */
const { RESEND_API_KEY: _key, RESEND_FROM: _from, ...withoutResend } = valid;

// fails if: the API starts without knowing where the database is, or the message does not name the variable
it.each([
  { missing: "API_DATABASE_URL", env: { REDIS_URL: valid.REDIS_URL } },
  { missing: "REDIS_URL", env: { API_DATABASE_URL: valid.API_DATABASE_URL } },
])("refuses to start without $missing and names it", ({ missing, env }) => {
  expect(() => loadConfig(env)).toThrow(ConfigError);
  expect(() => loadConfig(env)).toThrow(missing);
});

// fails if: the API starts without what the login needs, or the message does not name the variable
it.each([
  "BETTER_AUTH_SECRET",
  "BETTER_AUTH_URL",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "MICROSOFT_CLIENT_ID",
  "MICROSOFT_CLIENT_SECRET",
])("refuses to start without %s and names it", (missing) => {
  const env = Object.fromEntries(Object.entries(valid).filter(([name]) => name !== missing));
  expect(() => loadConfig(env)).toThrow(ConfigError);
  expect(() => loadConfig(env)).toThrow(missing);
});

// fails if: a guessable secret or a login address that is not http(s) is accepted
it.each([
  { name: "a secret shorter than 32 characters", env: { BETTER_AUTH_SECRET: "short" }, variable: "BETTER_AUTH_SECRET" },
  {
    name: "a login address that is not http(s)",
    env: { BETTER_AUTH_URL: "ftp://x/api/auth" },
    variable: "BETTER_AUTH_URL",
  },
])("rejects $name", ({ env, variable }) => {
  expect(() => loadConfig({ ...valid, ...env })).toThrow(variable);
});

it("lists every missing variable at once", () => {
  expect(() => loadConfig({})).toThrow(/API_DATABASE_URL.*REDIS_URL/s);
});

it("an empty required variable counts as missing", () => {
  expect(() => loadConfig({ ...valid, REDIS_URL: "" })).toThrow("REDIS_URL");
});

it("rejects a PORT that is not a number", () => {
  expect(() => loadConfig({ ...valid, PORT: "abc" })).toThrow("PORT");
});

// fails if: a test that starts the API as a process has to pick a port before the API takes it (#367), or a server
// outside development listens on a port nobody configured
it("PORT=0 lets the system pick the port in development only", () => {
  expect(loadConfig({ ...valid, NODE_ENV: "development", PORT: "0" }).port).toBe(0);
  expect(() => loadConfig({ ...valid, PORT: "0" })).toThrow("PORT");
  expect(() => loadConfig({ ...valid, NODE_ENV: "test", PORT: "0" })).toThrow("PORT");
});

it("uses the defaults when only the required variables are set", () => {
  expect(loadConfig(valid)).toEqual({
    host: "::",
    port: 3000,
    shutdownTimeoutMs: 10_000,
    logLevel: "info",
    databaseUrl: "postgres://user:pass@db.internal:5432/agora_api",
    redisUrl: "redis://cache.internal:6379",
    auth: {
      secret: "a-secret-of-at-least-thirty-two-characters",
      baseUrl: "https://app.example.com/api/auth",
      google: { clientId: "google-id", clientSecret: "google-secret" },
      microsoft: { clientId: "microsoft-id", clientSecret: "microsoft-secret" },
    },
    temporal: { address: "localhost:7233", namespace: "default" },
    fullErrorStack: false,
    devSignIn: false,
    signUp: "invite",
    signUpLimits: { perIpPerDay: 5, perDay: 200 },
    ownerOpeningWindowMs: 1_800_000,
    agentRequestCaps: { messageMaxAgents: 3, agentMaxQueuedRuns: 5 },
    billingEnforcement: {
      enforcement: "off",
      runReserveMillicredits: 5_000,
      callIdleMs: 600_000,
      multiplier: 3,
      multipliers: { voice: 3, meeting: 3 },
    },
    libraryUpload: { maxBytes: 52_428_800, kinds: ["md", "txt", "pdf", "docx", "pptx", "csv"] },
    toolServerAllowedHosts: [],
    toolCatalogClients: [],
    resend: { apiKey: "re_config_test_key", from: "Ágora <no-reply@tryagora.ai>" },
  });
});

// fails if: full error messages can be enabled outside an explicitly selected development environment
it("full error stacks require both development and the explicit flag", () => {
  expect(loadConfig({ ...valid, NODE_ENV: "development" }).fullErrorStack).toBe(false);
  expect(loadConfig({ ...valid, NODE_ENV: "development", LOG_ERROR_STACK_FULL: "false" }).fullErrorStack).toBe(false);
  expect(loadConfig({ ...valid, NODE_ENV: "development", LOG_ERROR_STACK_FULL: "true" }).fullErrorStack).toBe(true);
  expect(() => loadConfig({ ...valid, LOG_ERROR_STACK_FULL: "true" })).toThrow("LOG_ERROR_STACK_FULL");
  expect(() => loadConfig({ ...valid, NODE_ENV: "production", LOG_ERROR_STACK_FULL: "true" })).toThrow(
    "LOG_ERROR_STACK_FULL",
  );
  expect(() => loadConfig({ ...valid, NODE_ENV: "test", LOG_ERROR_STACK_FULL: "true" })).toThrow(
    "LOG_ERROR_STACK_FULL",
  );
  expect(() => loadConfig({ ...valid, NODE_ENV: "development", LOG_ERROR_STACK_FULL: "yes" })).toThrow(
    "LOG_ERROR_STACK_FULL",
  );
});

// fails if: an unsupported NODE_ENV silently starts the API even with full stacks disabled
it("rejects an unsupported NODE_ENV when full error stacks are disabled", () => {
  expect(() => loadConfig({ ...valid, NODE_ENV: "staging", LOG_ERROR_STACK_FULL: "false" })).toThrow("NODE_ENV");
});

it("reads PORT and LOG_LEVEL from the environment", () => {
  expect(loadConfig({ ...valid, PORT: "8080", LOG_LEVEL: "debug" })).toMatchObject({ port: 8080, logLevel: "debug" });
});

// fails if: the API listens on IPv4 only and a private network that resolves to IPv6 cannot reach it
it("listens on every IPv6 and IPv4 address unless HOST says otherwise", () => {
  expect(loadConfig(valid).host).toBe("::");
  expect(loadConfig({ ...valid, HOST: "0.0.0.0" }).host).toBe("0.0.0.0");
});

// fails if: a bracketed or mistyped address reaches the server and only fails when it tries to listen
it.each(["[::]", "0.0.0", "api.internal"])("rejects HOST=%s, which is not an IP address", (host) => {
  expect(() => loadConfig({ ...valid, HOST: host })).toThrow("HOST");
});

it("the migrations command only requires the database URL", () => {
  expect(loadMigrateConfig({ API_DATABASE_URL: valid.API_DATABASE_URL }, [])).toEqual({
    databaseUrl: "postgres://user:pass@db.internal:5432/agora_api",
    migrationsDir: undefined,
    createDatabase: false,
  });
  expect(() => loadMigrateConfig({}, [])).toThrow("API_DATABASE_URL");
});

// fails if: the migrations command creates the database without being asked, or ignores the request (#28)
it("the migrations command creates the database only with --create-database", () => {
  const env = { API_DATABASE_URL: valid.API_DATABASE_URL };
  expect(loadMigrateConfig(env, []).createDatabase).toBe(false);
  expect(loadMigrateConfig(env, ["--create-database"]).createDatabase).toBe(true);
});

// fails if: a mistyped flag is ignored and the command runs without the creation the caller asked for
it("the migrations command refuses an argument it does not know", () => {
  const env = { API_DATABASE_URL: valid.API_DATABASE_URL };
  expect(() => loadMigrateConfig(env, ["--create-db"])).toThrow(ConfigError);
  expect(() => loadMigrateConfig(env, ["--create-db"])).toThrow("--create-db");
});

// fails if: the sign-in without a provider can be turned on in production, or with NODE_ENV left to its default
it.each([
  { name: "NODE_ENV=production", env: { NODE_ENV: "production" } },
  { name: "NODE_ENV unset, which means production", env: {} },
  { name: "NODE_ENV=test", env: { NODE_ENV: "test" } },
])("refuses to start with DEV_SIGN_IN=true and $name", ({ env }) => {
  expect(() => loadConfig({ ...valid, ...env, DEV_SIGN_IN: "true" })).toThrow(ConfigError);
  expect(() => loadConfig({ ...valid, ...env, DEV_SIGN_IN: "true" })).toThrow("DEV_SIGN_IN");
});

// fails if: the sign-in without a provider is on by default, or cannot be turned on in development
it("turns the sign-in without a provider on only with DEV_SIGN_IN=true and NODE_ENV=development", () => {
  expect(loadConfig(valid).devSignIn).toBe(false);
  expect(loadConfig({ ...valid, NODE_ENV: "development" }).devSignIn).toBe(false);
  expect(loadConfig({ ...valid, NODE_ENV: "development", DEV_SIGN_IN: "false" }).devSignIn).toBe(false);
  expect(loadConfig({ ...valid, NODE_ENV: "development", DEV_SIGN_IN: "true" }).devSignIn).toBe(true);
  expect(() => loadConfig({ ...valid, NODE_ENV: "development", DEV_SIGN_IN: "yes" })).toThrow("DEV_SIGN_IN");
});

// fails if: sign-up cannot be opened without a code change, or a typo opens it (#1074)
it("sign-up is by invitation unless SIGN_UP opens it", () => {
  expect(loadConfig({ ...valid, SIGN_UP: "open", BILLING_ENFORCEMENT: "on" }).signUp).toBe("open");
  expect(loadConfig({ ...valid, SIGN_UP: "invite" }).signUp).toBe("invite");
  expect(() => loadConfig({ ...valid, SIGN_UP: "true" })).toThrow("SIGN_UP");
});

// fails if: open sign-up starts while the Trial's credits are not enforced, so a stranger's Runs would spend the
// models on Agora's account without a stop (#1413, ADR-0173)
it("refuses open sign-up without billing enforcement", () => {
  expect(() => loadConfig({ ...valid, SIGN_UP: "open", BILLING_ENFORCEMENT: "off" })).toThrow("SIGN_UP");
  expect(() => loadConfig({ ...valid, SIGN_UP: "open" })).toThrow("BILLING_ENFORCEMENT=on");
  expect(loadConfig({ ...valid, SIGN_UP: "invite", BILLING_ENFORCEMENT: "off" }).signUp).toBe("invite");
});

// fails if: the limits of open sign-up are fixed in code, or accept a negative or fractional number (#1413)
it("reads the daily limits of open sign-up from the environment", () => {
  expect(loadConfig(valid).signUpLimits).toEqual({ perIpPerDay: 5, perDay: 200 });
  const config = loadConfig({ ...valid, SIGN_UP_DAILY_LIMIT_PER_IP: "2", SIGN_UP_DAILY_LIMIT: "30" });
  expect(config.signUpLimits).toEqual({ perIpPerDay: 2, perDay: 30 });
  expect(() => loadConfig({ ...valid, SIGN_UP_DAILY_LIMIT_PER_IP: "-1" })).toThrow("SIGN_UP_DAILY_LIMIT_PER_IP");
  expect(() => loadConfig({ ...valid, SIGN_UP_DAILY_LIMIT: "1.5" })).toThrow("SIGN_UP_DAILY_LIMIT");
});

// fails if: the window that keeps one recorded opening per reading session of an Owner cannot be set (#21)
it("reads the window of an Owner's openings from the environment", () => {
  expect(loadConfig({ ...valid, OWNER_OPENING_WINDOW_MS: "60000" }).ownerOpeningWindowMs).toBe(60_000);
});

// fails if: the caps on the agents a message calls are fixed in code, or accept zero (#383)
it("reads the caps on the agents a message calls from the environment", () => {
  const config = loadConfig({ ...valid, MESSAGE_MAX_AGENTS: "2", AGENT_MAX_QUEUED_RUNS: "8" });
  expect(config.agentRequestCaps).toEqual({ messageMaxAgents: 2, agentMaxQueuedRuns: 8 });
  expect(() => loadConfig({ ...valid, MESSAGE_MAX_AGENTS: "0" })).toThrow("MESSAGE_MAX_AGENTS");
  expect(() => loadConfig({ ...valid, AGENT_MAX_QUEUED_RUNS: "0" })).toThrow("AGENT_MAX_QUEUED_RUNS");
});

it.each(["0", "-1", "1.5", "abc"])("rejects an Owner opening window of %s", (value) => {
  expect(() => loadConfig({ ...valid, OWNER_OPENING_WINDOW_MS: value })).toThrow("OWNER_OPENING_WINDOW_MS");
});

// fails if: operators cannot bound shutdown or Node silently clamps an invalid timer
it("reads the shutdown deadline from the environment", () => {
  expect(loadConfig({ ...valid, SHUTDOWN_TIMEOUT_MS: "200" }).shutdownTimeoutMs).toBe(200);
});

it.each(["0", "-1", "1.5", "abc", "2147483648"])("rejects shutdown deadline %s", (value) => {
  expect(() => loadConfig({ ...valid, SHUTDOWN_TIMEOUT_MS: value })).toThrow("SHUTDOWN_TIMEOUT_MS");
});

// fails if: the API starts in production with no way to send the invite and sign-in emails, or the message does not
// say which variable is missing and why
it.each([
  { name: "NODE_ENV=production", env: { ...withoutResend, NODE_ENV: "production" } },
  { name: "NODE_ENV unset, which means production", env: withoutResend },
])("refuses to start without RESEND_API_KEY with $name, and says it is needed in production", ({ env }) => {
  expect(() => loadConfig(env)).toThrow(ConfigError);
  expect(() => loadConfig(env)).toThrow("RESEND_API_KEY is required (in production");
});

// fails if: development or the tests need a Resend key, or send through Resend without one
it.each(["development", "test"])(
  "with NODE_ENV=%s and no RESEND_API_KEY, the emails stay on the log mailer",
  (nodeEnv) => {
    expect(loadConfig({ ...withoutResend, NODE_ENV: nodeEnv }).resend).toBeUndefined();
  },
);

// fails if: a key without a sender starts the API, whose first email Resend would then refuse
it.each(["development", "production"])("with NODE_ENV=%s, RESEND_API_KEY without RESEND_FROM refuses", (nodeEnv) => {
  const { RESEND_FROM: _, ...env } = valid;
  expect(() => loadConfig({ ...env, NODE_ENV: nodeEnv })).toThrow("RESEND_FROM is required");
});

// fails if: a sender Resend cannot use is accepted, or the refusal quotes the key
it.each(["no-reply", "Ágora no-reply@tryagora.ai", "Ágora <no-reply>"])("rejects RESEND_FROM=%s", (from) => {
  const load = () => loadConfig({ ...valid, RESEND_FROM: from });
  expect(load).toThrow("RESEND_FROM");
  expect(load).not.toThrow("re_config_test_key");
});

// fails if: a sender without a display name, which Resend accepts, is refused
it("accepts a RESEND_FROM that is a bare address", () => {
  expect(loadConfig({ ...valid, RESEND_FROM: "no-reply@tryagora.ai" }).resend?.from).toBe("no-reply@tryagora.ai");
});

// fails if: the API exports telemetry without an OTLP endpoint (development and tests), or ignores the switch-off
it.each([
  { env: {}, enabled: false },
  { env: { OTEL_EXPORTER_OTLP_ENDPOINT: "" }, enabled: false },
  { env: { OTEL_SERVICE_NAME: "agora-api" }, enabled: false },
  { env: { OTEL_EXPORTER_OTLP_ENDPOINT: "https://otlp.example.com/otlp" }, enabled: true },
  { env: { OTEL_EXPORTER_OTLP_ENDPOINT: "https://otlp.example.com/otlp", OTEL_SDK_DISABLED: "true" }, enabled: false },
])("telemetry is on only with an OTLP endpoint: $env", ({ env, enabled }) => {
  expect(loadTelemetryConfig(env)).toEqual({ enabled });
});

// fails if: the Core's address and token are not read together, or a short token starts the API (#245)
it("reads the Core's address with its token, and without both the Library has no Core", () => {
  const core = { CORE_URL: "http://core.internal:3100", CORE_API_TOKEN: "a-token-of-at-least-thirty-two-chars" };

  expect(loadConfig({ ...valid, ...core }).core).toEqual({
    url: "http://core.internal:3100",
    token: "a-token-of-at-least-thirty-two-chars",
  });
  expect(loadConfig(valid).core).toBeUndefined();
  expect(() => loadConfig({ ...valid, CORE_URL: core.CORE_URL })).toThrow("CORE_API_TOKEN is required");
  expect(() => loadConfig({ ...valid, CORE_API_TOKEN: core.CORE_API_TOKEN })).toThrow("CORE_URL is required");
  expect(() => loadConfig({ ...valid, ...core, CORE_API_TOKEN: "short" })).toThrow("CORE_API_TOKEN is invalid");
});

// fails if: the Connectors' address and token are not read together, or a short token starts the API (#246)
it("reads the Connectors' address with its token, and without both the Library has no Connectors", () => {
  const connectors = {
    CONNECTORS_URL: "http://connectors.internal:3300",
    CONNECTORS_API_TOKEN: "a-token-of-at-least-thirty-two-chars",
  };

  expect(loadConfig({ ...valid, ...connectors }).connectors).toEqual({
    url: "http://connectors.internal:3300",
    token: "a-token-of-at-least-thirty-two-chars",
  });
  expect(loadConfig(valid).connectors).toBeUndefined();
  expect(() => loadConfig({ ...valid, CONNECTORS_URL: connectors.CONNECTORS_URL })).toThrow(
    "CONNECTORS_API_TOKEN is required",
  );
  expect(() => loadConfig({ ...valid, CONNECTORS_API_TOKEN: connectors.CONNECTORS_API_TOKEN })).toThrow(
    "CONNECTORS_URL is required",
  );
  expect(() => loadConfig({ ...valid, ...connectors, CONNECTORS_API_TOKEN: "short" })).toThrow(
    "CONNECTORS_API_TOKEN is invalid",
  );
});

// fails if: the vault's address and token are not read together, or a short token starts the API (#247)
it("reads the vault's address with its token, and without both the Library connects no source", () => {
  const vault = {
    CREDENTIALS_URL: "http://credentials.internal:3200",
    CREDENTIALS_API_TOKEN: "a-token-of-at-least-thirty-two-chars",
  };

  expect(loadConfig({ ...valid, ...vault }).credentials).toEqual({
    url: "http://credentials.internal:3200",
    token: "a-token-of-at-least-thirty-two-chars",
  });
  expect(loadConfig(valid).credentials).toBeUndefined();
  expect(() => loadConfig({ ...valid, CREDENTIALS_URL: vault.CREDENTIALS_URL })).toThrow(
    "CREDENTIALS_API_TOKEN is required",
  );
  expect(() => loadConfig({ ...valid, CREDENTIALS_API_TOKEN: vault.CREDENTIALS_API_TOKEN })).toThrow(
    "CREDENTIALS_URL is required",
  );
  expect(() => loadConfig({ ...valid, ...vault, CREDENTIALS_API_TOKEN: "short" })).toThrow(
    "CREDENTIALS_API_TOKEN is invalid",
  );
});

// fails if: the limits of a file sent to the Library are not 50 MB of every type it takes (#2, D2) by default, or not
// the configured ones
it.each([
  { env: {}, want: { maxBytes: 52_428_800, kinds: ["md", "txt", "pdf", "docx", "pptx", "csv"] } },
  {
    env: { LIBRARY_UPLOAD_MAX_BYTES: "1048576", LIBRARY_UPLOAD_TYPES: "md" },
    want: { maxBytes: 1_048_576, kinds: ["md"] },
  },
  { env: { LIBRARY_UPLOAD_TYPES: " txt , md " }, want: { maxBytes: 52_428_800, kinds: ["txt", "md"] } },
  // The ceiling the web's proxy also holds (apps/web/library-upload-limit.envsh): change both together.
  {
    env: { LIBRARY_UPLOAD_MAX_BYTES: "9007199254740991" },
    want: { maxBytes: 9_007_199_254_740_991, kinds: ["md", "txt", "pdf", "docx", "pptx", "csv"] },
  },
])("a file sent to the Library may be $want", ({ env, want }) => {
  expect(loadConfig({ ...valid, ...env }).libraryUpload).toEqual(want);
});

// fails if: the API starts with a type the Library does not take (an image), or with no limit at all
it.each([
  { env: { LIBRARY_UPLOAD_TYPES: "md,png" }, error: "LIBRARY_UPLOAD_TYPES is invalid" },
  { env: { LIBRARY_UPLOAD_TYPES: "," }, error: "LIBRARY_UPLOAD_TYPES is invalid" },
  { env: { LIBRARY_UPLOAD_MAX_BYTES: "0" }, error: "LIBRARY_UPLOAD_MAX_BYTES is invalid" },
  { env: { LIBRARY_UPLOAD_MAX_BYTES: "9007199254740992" }, error: "LIBRARY_UPLOAD_MAX_BYTES is invalid" },
])("refuses to start with $env", ({ env, error }) => {
  expect(() => loadConfig({ ...valid, ...env })).toThrow(error);
});

// fails if: the hosts that skip the defence against SSRF can be set in production, or are not read elsewhere (#382)
it("reads TOOL_SERVER_ALLOWED_HOSTS outside production only, and allows no host by default", () => {
  expect(loadConfig(valid).toolServerAllowedHosts).toEqual([]);
  expect(
    loadConfig({
      ...withoutResend,
      NODE_ENV: "development",
      TOOL_SERVER_ALLOWED_HOSTS: "127.0.0.1:4100, localhost:4200",
    }).toolServerAllowedHosts,
  ).toEqual(["127.0.0.1:4100", "localhost:4200"]);
  expect(() => loadConfig({ ...valid, TOOL_SERVER_ALLOWED_HOSTS: "127.0.0.1:4100" })).toThrow(
    "TOOL_SERVER_ALLOWED_HOSTS",
  );
});

// fails if: a catalog client is lost or reshaped on its way to the authorization at its server, or bad JSON is taken (#642)
it("reads the catalog's OAuth clients by server, and refuses TOOL_CATALOG_CLIENTS that is not JSON", () => {
  const catalog = [
    {
      serverUrl: "https://mcp.linear.app/mcp",
      clientId: "agora-linear",
      tokenEndpointAuthMethod: "none",
      issuer: "https://mcp.linear.app",
    },
  ];

  expect(loadConfig({ ...valid, TOOL_CATALOG_CLIENTS: JSON.stringify(catalog) }).toolCatalogClients).toEqual([
    {
      serverUrl: "https://mcp.linear.app/mcp",
      client: {
        clientId: "agora-linear",
        clientSecret: null,
        tokenEndpointAuthMethod: "none",
        issuer: "https://mcp.linear.app",
      },
    },
  ]);
  expect(() => loadConfig({ ...valid, TOOL_CATALOG_CLIENTS: "[{" })).toThrow("TOOL_CATALOG_CLIENTS");
});

// fails if: calls turn on with part of the LiveKit variables, or a partial set passes in silence (ADR-0138)
it("reads the call media from the three LiveKit variables, and refuses only some of them", () => {
  const livekit = {
    LIVEKIT_URL: "wss://agora-staging.livekit.cloud",
    LIVEKIT_API_KEY: "APIkey",
    LIVEKIT_API_SECRET: "a-livekit-secret",
  };
  expect(loadConfig(valid).callMedia).toBeUndefined();
  expect(loadConfig({ ...valid, ...livekit }).callMedia).toEqual({
    url: "wss://agora-staging.livekit.cloud",
    apiKey: "APIkey",
    apiSecret: "a-livekit-secret",
  });
  expect(() => loadConfig({ ...valid, LIVEKIT_URL: livekit.LIVEKIT_URL })).toThrow(
    "LIVEKIT_API_KEY is required (the call media needs LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET, or none",
  );
});

// fails if: the bridge's token is read without the call media, or a short one passes (ADR-0140)
it("reads the call bridge's token only beside the call media, and of 32 characters at least", () => {
  const livekit = {
    LIVEKIT_URL: "wss://agora-staging.livekit.cloud",
    LIVEKIT_API_KEY: "APIkey",
    LIVEKIT_API_SECRET: "a-livekit-secret",
  };
  const token = "b".repeat(32);
  expect(loadConfig({ ...valid, ...livekit }).callBridgeToken).toBeUndefined();
  expect(loadConfig({ ...valid, ...livekit, CALL_BRIDGE_TOKEN: token }).callBridgeToken).toBe(token);
  expect(() => loadConfig({ ...valid, CALL_BRIDGE_TOKEN: token })).toThrow("CALL_BRIDGE_TOKEN");
  expect(() => loadConfig({ ...valid, ...livekit, CALL_BRIDGE_TOKEN: "short" })).toThrow("CALL_BRIDGE_TOKEN");
});

// fails if: the catalog comes from a gateway configured by half, or a partial set passes in silence (#1225, ADR-0141)
it("reads the LLM gateway from its URL and key, both or neither", () => {
  const gateway = { LLM_GATEWAY_URL: "http://llm-gateway.railway.internal:8080", LLM_GATEWAY_API_KEY: "sk-gw" };

  expect(loadConfig(valid).llmGateway).toBeUndefined();
  expect(loadConfig({ ...valid, ...gateway }).llmGateway).toEqual({
    url: "http://llm-gateway.railway.internal:8080",
    apiKey: "sk-gw",
  });
  expect(() => loadConfig({ ...valid, LLM_GATEWAY_URL: gateway.LLM_GATEWAY_URL })).toThrow(
    "LLM_GATEWAY_API_KEY is required (the LLM gateway needs LLM_GATEWAY_URL and LLM_GATEWAY_API_KEY, or neither)",
  );
});

// fails if: the team's feedback address is not read, an invalid one is taken, or an empty one turns feedback on (#1232)
it("reads the team's feedback address, optional and checked as an email", () => {
  expect(loadConfig(valid).feedbackEmailTo).toBeUndefined();
  expect(loadConfig({ ...valid, FEEDBACK_EMAIL_TO: "" }).feedbackEmailTo).toBeUndefined();
  expect(loadConfig({ ...valid, FEEDBACK_EMAIL_TO: "team@tryagora.ai" }).feedbackEmailTo).toBe("team@tryagora.ai");
  expect(() => loadConfig({ ...valid, FEEDBACK_EMAIL_TO: "not-an-address" })).toThrow("FEEDBACK_EMAIL_TO");
});

// Built at run time, so no whole key-shaped value sits in the source (the pre-commit secret check).
const stripeKey = (mode: string) => ["sk", mode, "config0test0key"].join("_");

// fails if: the payments turn on with part of the Stripe variables, a price id is not a price, or a partial set
// passes in silence (ADR-0150)
it("reads Stripe from its key, webhook secret and the three plans' prices, all or none", () => {
  const stripe = {
    STRIPE_SECRET_KEY: stripeKey("test"),
    STRIPE_WEBHOOK_SECRET: "a-webhook-secret",
    STRIPE_PRICE_STARTER: "price_s",
    STRIPE_PRICE_GROWTH: "price_g",
    STRIPE_PRICE_SCALE: "price_c",
  };
  expect(loadConfig(valid).payments).toBeUndefined();
  expect(loadConfig({ ...valid, ...stripe }).payments).toEqual({
    secretKey: stripeKey("test"),
    webhookSecret: "a-webhook-secret",
    prices: { starter: "price_s", growth: "price_g", scale: "price_c" },
  });
  const { STRIPE_PRICE_SCALE: _scale, ...withoutScale } = stripe;
  expect(() => loadConfig({ ...valid, ...withoutScale })).toThrow("STRIPE_SECRET_KEY");
  expect(() => loadConfig({ ...valid, ...stripe, STRIPE_PRICE_GROWTH: "prod_g" })).toThrow("STRIPE_PRICE_GROWTH");
  // #1333: only test mode for now; a live key never reaches the adapter.
  expect(() => loadConfig({ ...valid, ...stripe, STRIPE_SECRET_KEY: stripeKey("live") })).toThrow(
    "only a Stripe test key",
  );
});

// fails if: the fake Stripe of the end-to-end stack is not reached, or a Stripe address other than Stripe's own is taken
// in production (#1412)
it("takes another Stripe address only outside production, for the fake Stripe of the end-to-end tests", () => {
  const stripe = {
    STRIPE_SECRET_KEY: stripeKey("test"),
    STRIPE_WEBHOOK_SECRET: "a-webhook-secret",
    STRIPE_PRICE_STARTER: "price_s",
    STRIPE_PRICE_GROWTH: "price_g",
    STRIPE_PRICE_SCALE: "price_c",
    STRIPE_API_URL: "http://127.0.0.1:4242",
  };
  expect(loadConfig({ ...valid, ...stripe, NODE_ENV: "development" }).payments?.baseUrl).toBe("http://127.0.0.1:4242");
  expect(() => loadConfig({ ...valid, ...stripe })).toThrow("STRIPE_API_URL");
});

// fails if: the prices command runs with a live key, or without one (ADR-0150: test mode only in this slice)
it("the prices command takes only a Stripe test key", () => {
  expect(loadPaymentsCommandConfig({ STRIPE_SECRET_KEY: stripeKey("test") })).toEqual({ secretKey: stripeKey("test") });
  expect(() => loadPaymentsCommandConfig({ STRIPE_SECRET_KEY: stripeKey("live") })).toThrow("only a Stripe test key");
  expect(() => loadPaymentsCommandConfig({})).toThrow("STRIPE_SECRET_KEY");
});

// fails if: the API bills a call's minutes at another multiplier than the one set for voice or the meeting, or takes one
// out of 1 to 10 (#1339, ADR-0145)
it("reads the voice and meeting multipliers over the general one, and refuses one out of range", () => {
  expect(
    loadConfig({ ...valid, BILLING_MULTIPLIER: "2", BILLING_MULTIPLIER_MEETING: "4.5" }).billingEnforcement.multipliers,
  ).toEqual({ voice: 2, meeting: 4.5 });
  expect(() => loadConfig({ ...valid, BILLING_MULTIPLIER_VOICE: "11" })).toThrow("BILLING_MULTIPLIER_VOICE");
  expect(() => loadConfig({ ...valid, BILLING_MULTIPLIER: "0.5" })).toThrow("BILLING_MULTIPLIER");
});

// fails if: the API estimates a Run from before the usage events at another multiplier than the Run Worker's for text
// (#1348, ADR-0156)
it("reads the text multiplier over the general one, as the Run Worker does", () => {
  expect(loadConfig({ ...valid, BILLING_MULTIPLIER: "2" }).billingEnforcement.multiplier).toBe(2);
  expect(
    loadConfig({ ...valid, BILLING_MULTIPLIER: "2", BILLING_MULTIPLIER_TEXT: "2.5" }).billingEnforcement.multiplier,
  ).toBe(2.5);
  expect(() => loadConfig({ ...valid, BILLING_MULTIPLIER_TEXT: "11" })).toThrow("BILLING_MULTIPLIER_TEXT");
});

// fails if: the minutes a silent call keeps its agents are not read, or accept 0 (#1370)
it("BILLING_CALL_IDLE_MINUTES sets how long a silent call keeps its agents", () => {
  expect(loadConfig({ ...valid, BILLING_CALL_IDLE_MINUTES: "15" }).billingEnforcement.callIdleMs).toBe(900_000);
  expect(() => loadConfig({ ...valid, BILLING_CALL_IDLE_MINUTES: "0" })).toThrow();
});
