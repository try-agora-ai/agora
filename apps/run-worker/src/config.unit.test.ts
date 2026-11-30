import { catalogModelIds, subscriptionModelIds } from "@agora/domain";
import { expect, it } from "vitest";
import { ConfigError, loadConfig, loadTelemetryConfig } from "./config.ts";

const required = {
  API_DATABASE_URL: "postgres://user:pass@db.internal:5432/agora_api",
  REDIS_URL: "redis://cache.internal:6379",
  OPENAI_API_KEY: "sk-test",
  // #1413 (ADR-0173): required in production, which NODE_ENV defaults to.
  SIGN_UP: "invite",
};

// fails if: the turn's judge of the chat and the call does not default to the cheap model, or cannot be chosen (#1328)
it("configures the turn's judge model and defaults to Luna", () => {
  expect(loadConfig(required).turnJudgeModel).toBe("gpt-6-luna");
  expect(loadConfig({ ...required, TURN_JUDGE_MODEL: "gpt-6.1-sol" }).turnJudgeModel).toBe("gpt-6.1-sol");
});

// fails if: the judge of the Tools' operations does not default to the cheap model, or cannot be chosen (ADR-0168)
it("configures the operation judge's model and defaults to Luna", () => {
  expect(loadConfig(required).toolOperationJudgeModel).toBe("gpt-6-luna");
  const chosen = loadConfig({ ...required, TOOL_OPERATION_JUDGE_MODEL: "gpt-6.1-sol" });
  expect(chosen.toolOperationJudgeModel).toBe("gpt-6.1-sol");
});

// fails if: the credit warnings (ADR-0160) cannot reach Resend, or a key without a sender starts a worker that sends nothing
it("reads Resend's key and sender for the credit warnings, and refuses a key without a sender", () => {
  expect(loadConfig(required).resend).toBeUndefined();
  expect(
    loadConfig({ ...required, RESEND_API_KEY: "re_test", RESEND_FROM: "Ágora <no-reply@tryagora.test>" }).resend,
  ).toEqual({ apiKey: "re_test", from: "Ágora <no-reply@tryagora.test>" });
  expect(() => loadConfig({ ...required, RESEND_API_KEY: "re_test" })).toThrow(ConfigError);
  expect(() => loadConfig({ ...required, RESEND_API_KEY: "re_test", RESEND_FROM: "nobody" })).toThrow(ConfigError);
});

// fails if: deployment configuration cannot choose the memory model or the default changes silently
it("configures the maintenance model and defaults to Luna", () => {
  expect(loadConfig(required).memoryMaintenanceModel).toBe("gpt-6-luna");
  expect(loadConfig({ ...required, MEMORY_MAINTENANCE_MODEL: "gpt-6.1-sol" }).memoryMaintenanceModel).toBe(
    "gpt-6.1-sol",
  );
  expect(() => loadConfig({ ...required, MEMORY_MAINTENANCE_MODEL: "invalid model" })).toThrow(ConfigError);
});

// fails if: configuring subscriptions is ignored or a worker starts without durable token storage
it("reads optional subscription credentials and requires durable storage when configured", () => {
  const env = {
    ...required,
    CODEX_OAUTH_CREDENTIAL: "codex-canary",
    ANTHROPIC_OAUTH_CREDENTIAL: "claude-canary",
    SUBSCRIPTION_WORKSPACE_IDS: " workspace_a, workspace_b, ",
    SUBSCRIPTION_CREDENTIALS_DIR: "/durable/subscriptions",
  };
  expect(loadConfig(env)).toMatchObject({
    subscriptions: {
      codex: "codex-canary",
      anthropic: "claude-canary",
      workspaceIds: ["workspace_a", "workspace_b"],
      directory: "/durable/subscriptions",
    },
  });
  expect(() => loadConfig({ ...env, SUBSCRIPTION_CREDENTIALS_DIR: "" })).toThrow(
    "SUBSCRIPTION_CREDENTIALS_DIR is required",
  );
  for (const absent of ["CODEX_OAUTH_CREDENTIAL", "ANTHROPIC_OAUTH_CREDENTIAL"]) {
    const one = { ...env, [absent]: undefined };
    expect(loadConfig(one).subscriptions).toMatchObject({
      codex: one.CODEX_OAUTH_CREDENTIAL,
      anthropic: one.ANTHROPIC_OAUTH_CREDENTIAL,
    });
    expect(loadConfig({ ...one, SUBSCRIPTION_WORKSPACE_IDS: undefined }).subscriptions?.workspaceIds).toEqual([]);
    expect(() => loadConfig({ ...one, SUBSCRIPTION_CREDENTIALS_DIR: "" })).toThrow(
      "SUBSCRIPTION_CREDENTIALS_DIR is required",
    );
  }
});

// fails if: the starting values of #18 (items 9 and 11), of #20 (the limits, and 4 attempts waiting from 2 seconds),
// of #22 (the daily cost alert) and of #37 (60 seconds of a silent stream) are not the ones the worker runs with when
// nothing is set, or a run left queued without its workflow waits longer than a few seconds to be launched again
// (ADR-0034), or a search does not ask for 32 chunks on the models the worker knows and 16 on any other (#319, ADR-0048),
// or a wait for another run does not read every 2 s for up to 10 minutes, within a model's turn of 20 (#385, P2), or an
// approval does not wait 24 hours for its decision (#386)
it("with only the required variables, a run uses the starting values of #18, #20, #22, #37, #319, #385 and #386", () => {
  expect(loadConfig(required)).toEqual({
    databaseUrl: "postgres://user:pass@db.internal:5432/agora_api",
    redisUrl: "redis://cache.internal:6379",
    temporal: { address: "localhost:7233", namespace: "default" },
    openai: { apiKey: "sk-test" },
    billing: { multipliers: { text: 3, voice: 3, meeting: 3 } },
    memoryMaintenanceModel: "gpt-6-luna",
    turnJudgeModel: "gpt-6-luna",
    toolOperationJudgeModel: "gpt-6-luna",
    logLevel: "info",
    maxHeartbeatThrottleMs: 2_000,
    shutdownGraceMs: 0,
    stuck: { afterMs: 600_000, checkEveryMs: 60_000, abandonedAfterMs: 604_800_000 },
    relaunch: { afterMs: 5_000, checkEveryMs: 5_000 },
    approvalResend: { afterMs: 10_000, checkEveryMs: 10_000 },
    billingGraceMs: 604_800_000,
    billingVelocityPoolPercent: 20,
    stripeSecretKey: null,
    meetingGatewaySweep: { quietForMs: 300_000, checkEveryMs: 60_000 },
    agentRequestCaps: { messageMaxAgents: 3, agentMaxQueuedRuns: 5 },
    billingEnforcement: {
      enforcement: "off",
      runReserveMillicredits: 5_000,
      workspaceMaxWorkingRuns: 5,
      multiplier: 3,
    },
    toolServerAllowedHosts: [],
    run: {
      heartbeatIntervalMs: 2_000,
      heartbeatTimeoutMs: 30_000,
      modelTimeoutMs: 1_200_000,
      streamIdleTimeoutMs: 60_000,
      modelMaxAttempts: 4,
      modelRetryInitialMs: 2_000,
      contextTokens: 10_000,
      mostContextTokens: 32_000,
      maxOutputTokens: undefined,
      searchTopK: {
        fallback: 16,
        byModel: Object.fromEntries([...catalogModelIds(), ...subscriptionModelIds()].map((model) => [model, 32])),
      },
      limits: { maxSteps: 64, maxActiveMs: 1_800_000, maxCostMicroUsd: 5_000_000 },
      maxDurationMs: 2_700_000,
      permissionsMaxRedos: 2,
      approvalTtlMs: 86_400_000,
      roomMaxActiveRuns: 3,
      roomScheduleCheckMs: 60_000,
      runWait: { pollMs: 2_000, maxMs: 600_000 },
      dailyCostAlertMicroUsd: 20_000_000,
      billingMultiplier: 3,
    },
  });
});

// fails if: the budget of a run's conversation, its ceiling or the ceiling of its output is fixed in code (#984)
it("reads the conversation's budget, its ceiling and the ceiling of a call's output from the environment", () => {
  const config = loadConfig({
    ...required,
    RUN_CONTEXT_TOKENS: "8000",
    RUN_CONTEXT_MAX_TOKENS: "32000",
    RUN_MAX_OUTPUT_TOKENS: "4096",
  });

  expect(config.run).toMatchObject({ contextTokens: 8_000, mostContextTokens: 32_000, maxOutputTokens: 4_096 });
});

// fails if: the wait for another run is fixed in code (#385, P2 of epic #4)
it("reads how often and how long a run waits for another run from the environment", () => {
  const config = loadConfig({ ...required, RUN_WAIT_POLL_MS: "500", RUN_WAIT_MAX_MS: "120000" });

  expect(config.run.runWait).toEqual({ pollMs: 500, maxMs: 120_000 });
});

// fails if: a model's turn may end before a wait for another run that it holds, so a run waiting its whole time fails
// as timed out instead of going on without the other (#385)
it("refuses a model's turn that is not longer than the wait for another run", () => {
  const env = { ...required, RUN_MODEL_TIMEOUT_MS: "600000", RUN_WAIT_MAX_MS: "600000" };

  expect(() => loadConfig(env)).toThrow(ConfigError);
  expect(() => loadConfig(env)).toThrow("RUN_MODEL_TIMEOUT_MS is invalid");
});

// fails if: the number of chunks of a search is not read by model from the environment, or a list the worker cannot
// read starts it with numbers nobody chose (#319)
it("reads how many chunks a search asks for, by model and for any other, from the environment", () => {
  const config = loadConfig({
    ...required,
    RUN_SEARCH_TOP_K: "12",
    RUN_SEARCH_TOP_K_BY_MODEL: "gpt-5=40, gpt-4.1=24",
  });

  expect(config.run.searchTopK).toEqual({ fallback: 12, byModel: { "gpt-5": 40, "gpt-4.1": 24 } });
  for (const broken of ["gpt-5", "gpt-5=0", "gpt-5=101", "gpt-5=32,gpt-5=16", "=32"]) {
    expect(() => loadConfig({ ...required, RUN_SEARCH_TOP_K_BY_MODEL: broken })).toThrow(
      "RUN_SEARCH_TOP_K_BY_MODEL is invalid",
    );
  }
});

// fails if: a model an agent may run on, offered or by subscription, falls to the fallback of a model nobody
// named, so a catalog change leaves its searches with half the chunks unnoticed (#1254)
it("names every model of the catalog in the default chunks of a search", () => {
  const { byModel } = loadConfig(required).run.searchTopK;

  const unnamed = [...catalogModelIds(), ...subscriptionModelIds()].filter((model) => !Object.hasOwn(byModel, model));

  expect(unnamed).toEqual([]);
  expect(byModel["gpt-6-luna"]).toBe(32);
});

// fails if: the worker starts without the model's key or the database, or the error does not name what is missing
it.each(["OPENAI_API_KEY", "API_DATABASE_URL", "REDIS_URL"])("refuses to start without %s, naming it", (name) => {
  const env: Record<string, string> = { ...required };
  delete env[name];

  expect(() => loadConfig(env)).toThrow(ConfigError);
  expect(() => loadConfig(env)).toThrow(`${name} is required`);
});

// fails if: the limits are not read from the environment, so changing them needs a change of code (#20)
it("reads a run's limits from the environment", () => {
  const config = loadConfig({
    ...required,
    RUN_MAX_STEPS: "2",
    RUN_MAX_ACTIVE_MS: "60000",
    RUN_MAX_COST_USD: "0.25",
    RUN_MAX_DURATION_MS: "120000",
  });

  expect(config.run.limits).toEqual({ maxSteps: 2, maxActiveMs: 60_000, maxCostMicroUsd: 250_000 });
  expect(config.run.maxDurationMs).toBe(120_000);
});

// fails if: the number of redos after the Room's permissions changed is fixed in code, or accepts a negative one (#305)
it("reads how many times a run is redone after the Room's permissions changed from the environment", () => {
  expect(loadConfig({ ...required, RUN_PERMISSIONS_MAX_REDOS: "5" }).run.permissionsMaxRedos).toBe(5);
  expect(() => loadConfig({ ...required, RUN_PERMISSIONS_MAX_REDOS: "-1" })).toThrow(ConfigError);
});

// fails if: the runs working at once in a Room are fixed in code, or accept zero (#383)
it("reads how many runs work at once in a Room from the environment", () => {
  expect(loadConfig({ ...required, ROOM_MAX_ACTIVE_RUNS: "5" }).run.roomMaxActiveRuns).toBe(5);
  expect(() => loadConfig({ ...required, ROOM_MAX_ACTIVE_RUNS: "0" })).toThrow(ConfigError);
});

// fails if: how often the Room's schedule asks the runs it no longer hears whether they ended is fixed in code, or
// accepts a value that would ask without pause (#383, the review's first round)
it("reads how often the Room's schedule checks the runs it does not hear from the environment", () => {
  expect(loadConfig({ ...required, ROOM_SCHEDULE_CHECK_INTERVAL_MS: "5000" }).run.roomScheduleCheckMs).toBe(5000);
  expect(() => loadConfig({ ...required, ROOM_SCHEDULE_CHECK_INTERVAL_MS: "0" })).toThrow(ConfigError);
});

// fails if: how long an approval waits for its decision, or when a decision is told again, is not read from the
// environment, or a time of zero is taken (#386)
it("reads how long an approval waits, and when a decision is told again, from the environment", () => {
  const config = loadConfig({
    ...required,
    APPROVAL_TTL_MS: "120000",
    APPROVAL_RESEND_AFTER_MS: "3000",
    APPROVAL_RESEND_CHECK_INTERVAL_MS: "4000",
  });
  expect(config.run.approvalTtlMs).toBe(120_000);
  expect(config.approvalResend).toEqual({ afterMs: 3_000, checkEveryMs: 4_000 });
  expect(() => loadConfig({ ...required, APPROVAL_TTL_MS: "0" })).toThrow(ConfigError);
});

// fails if: how long an external call's gateway may be quiet before the system ends the call, or how often that is
// checked, is not read from the environment, or a quiet shorter than the gateway's own report window, or longer than the queue keeps its last report, is taken
// (#1270)
it("reads how long a meeting gateway may be quiet, and how often that is checked, from the environment", () => {
  const config = loadConfig({
    ...required,
    CALL_GATEWAY_QUIET_AFTER_MS: "600000",
    CALL_GATEWAY_CHECK_INTERVAL_MS: "30000",
  });
  expect(config.meetingGatewaySweep).toEqual({ quietForMs: 600_000, checkEveryMs: 30_000 });
  expect(() => loadConfig({ ...required, CALL_GATEWAY_QUIET_AFTER_MS: "60000" })).toThrow(ConfigError);
  expect(() => loadConfig({ ...required, CALL_GATEWAY_QUIET_AFTER_MS: "90000000" })).toThrow(ConfigError);
  expect(() => loadConfig({ ...required, CALL_GATEWAY_CHECK_INTERVAL_MS: "90000000" })).toThrow(ConfigError);
});

// fails if: the grace of a plan past due is not read in days from the environment, or a negative or unbounded one is
// taken (ADR-0152)
it("reads the days of grace before a plan past due is held", () => {
  expect(loadConfig({ ...required, BILLING_GRACE_DAYS: "3" }).billingGraceMs).toBe(259_200_000);
  expect(() => loadConfig({ ...required, BILLING_GRACE_DAYS: "-1" })).toThrow(ConfigError);
  expect(() => loadConfig({ ...required, BILLING_GRACE_DAYS: "91" })).toThrow(ConfigError);
});

// fails if: the automatic top-up's sweep takes a live Stripe key, or does not get the test one (ADR-0161)
it("reads only a test Stripe key for the automatic top-up", () => {
  expect(loadConfig({ ...required, STRIPE_SECRET_KEY: "sk_test_abc" }).stripeSecretKey).toBe("sk_test_abc");
  expect(() => loadConfig({ ...required, STRIPE_SECRET_KEY: "sk_live_abc" })).toThrow(ConfigError);
});

// fails if: the limit of cost is kept in dollars, as a fraction, or is not a whole number of millionths of a dollar:
// 2.01 times a million is 2009999.9999999998 in floating point (review of #198, round 2)
it("reads the limit of cost in dollars and keeps it as a whole number of millionths of a dollar", () => {
  const config = loadConfig({ ...required, RUN_MAX_COST_USD: "2.01" });

  expect(config.run.limits.maxCostMicroUsd).toBe(2_010_000);
});

// fails if: the threshold of the daily cost alert is not read in dollars, or not kept in whole millionths of a dollar
// (#22)
it("reads the threshold of a workspace's daily cost alert in dollars, as whole millionths of a dollar", () => {
  expect(loadConfig({ ...required, RUN_DAILY_COST_ALERT_USD: "7.5" }).run.dailyCostAlertMicroUsd).toBe(7_500_000);
});

// fails if: the safety net of a run's total time can be set below its limit of active work, so a run within its limits
// is ended as timed out (#20, item 6)
it("refuses a run's total time that is not longer than its active time", () => {
  const env = { ...required, RUN_MAX_ACTIVE_MS: "60000", RUN_MAX_DURATION_MS: "60000" };

  expect(() => loadConfig(env)).toThrow(ConfigError);
  expect(() => loadConfig(env)).toThrow("RUN_MAX_DURATION_MS is invalid");
});

// fails if: the limit past which a working run is failed as abandoned can be shorter than a run that waited for an
// approval lives, so a live run is failed under its workflow (#1116)
it("refuses an abandoned-run limit that is not longer than a run's total time and an approval's wait", () => {
  const env = { ...required, RUN_ABANDONED_AFTER_MS: "86400000" };

  expect(() => loadConfig(env)).toThrow(ConfigError);
  expect(() => loadConfig(env)).toThrow("RUN_ABANDONED_AFTER_MS is invalid");
  expect(loadConfig({ ...env, RUN_ABANDONED_AFTER_MS: "90000001" }).stuck.abandonedAfterMs).toBe(90_000_001);
});

// fails if: Temporal Cloud's settings are read wrong, so the worker connects without TLS or to another namespace
it("reads Temporal Cloud's address, namespace and API key", () => {
  const config = loadConfig({
    ...required,
    TEMPORAL_ADDRESS: "us-east-1.aws.api.temporal.io:7233",
    TEMPORAL_NAMESPACE: "agora.a1b2c",
    TEMPORAL_API_KEY: "key",
  });

  expect(config.temporal).toEqual({
    address: "us-east-1.aws.api.temporal.io:7233",
    namespace: "agora.a1b2c",
    apiKey: "key",
  });
});

// fails if: the worker exports telemetry without an OTLP endpoint (development and tests), or ignores the switch-off
it.each([
  { env: {}, enabled: false },
  { env: { OTEL_EXPORTER_OTLP_ENDPOINT: "" }, enabled: false },
  { env: { OTEL_SERVICE_NAME: "agora-run-worker" }, enabled: false },
  { env: { OTEL_EXPORTER_OTLP_ENDPOINT: "https://otlp.example.com/otlp" }, enabled: true },
  { env: { OTEL_EXPORTER_OTLP_ENDPOINT: "https://otlp.example.com/otlp", OTEL_SDK_DISABLED: "true" }, enabled: false },
])("telemetry is on only with an OTLP endpoint: $env", ({ env, enabled }) => {
  expect(loadTelemetryConfig(env)).toEqual({ enabled });
});

// fails if: the worker cannot reach the Core with its own token for the agent's search (#250), or starts with half of
// what it needs to reach it
it("the Core's address and the run worker's token go together, and without them there is no Core", () => {
  const core = { CORE_URL: "http://core.internal:3100", CORE_RUN_WORKER_TOKEN: "a-token-of-at-least-thirty-two-chars" };

  expect(loadConfig({ ...required, ...core }).core).toEqual({
    url: "http://core.internal:3100",
    token: "a-token-of-at-least-thirty-two-chars",
  });
  expect(loadConfig(required).core).toBeUndefined();
  expect(() => loadConfig({ ...required, CORE_URL: core.CORE_URL })).toThrow("CORE_RUN_WORKER_TOKEN is required");
  expect(() => loadConfig({ ...required, CORE_RUN_WORKER_TOKEN: core.CORE_RUN_WORKER_TOKEN })).toThrow(
    "CORE_URL is required",
  );
  expect(() => loadConfig({ ...required, ...core, CORE_RUN_WORKER_TOKEN: "short" })).toThrow(
    "CORE_RUN_WORKER_TOKEN is invalid",
  );
});

// fails if: the Output Checker is on without its model, its model or time limit are not read from the environment, or
// a time limit that would outlast its step's 10 s is accepted (#302)
it("the Output Checker is on only with OUTPUT_CHECKER_MODEL, its time limit under its step's 10 s", () => {
  const off = loadConfig(required);
  const on = loadConfig({ ...required, OUTPUT_CHECKER_MODEL: "gpt-4.1-mini" });
  const quicker = loadConfig({ ...required, OUTPUT_CHECKER_MODEL: "gpt-4.1-mini", OUTPUT_CHECKER_TIMEOUT_MS: "2000" });

  expect([off.outputCheckerModel, off.run.outputCheck]).toEqual([undefined, undefined]);
  expect([on.outputCheckerModel, on.run.outputCheck]).toEqual(["gpt-4.1-mini", { timeoutMs: 8_000 }]);
  expect(quicker.run.outputCheck).toEqual({ timeoutMs: 2_000 });
  expect(() =>
    loadConfig({ ...required, OUTPUT_CHECKER_MODEL: "gpt-4.1-mini", OUTPUT_CHECKER_TIMEOUT_MS: "10000" }),
  ).toThrow("OUTPUT_CHECKER_TIMEOUT_MS is invalid");
});

// fails if: the worker cannot read a Tool's token from the vault with its own token (#384), or starts with half of
// what it needs to reach it
it("the vault's address and the run worker's token go together, and without them there is no vault", () => {
  const vault = {
    CREDENTIALS_URL: "http://credentials.internal:3200",
    CREDENTIALS_RUN_WORKER_TOKEN: "a-token-of-at-least-thirty-two-chars",
  };

  expect(loadConfig({ ...required, ...vault }).credentials).toEqual({
    url: "http://credentials.internal:3200",
    token: "a-token-of-at-least-thirty-two-chars",
  });
  expect(loadConfig(required).credentials).toBeUndefined();
  expect(() => loadConfig({ ...required, CREDENTIALS_URL: vault.CREDENTIALS_URL })).toThrow(
    "CREDENTIALS_RUN_WORKER_TOKEN is required",
  );
  expect(() => loadConfig({ ...required, CREDENTIALS_RUN_WORKER_TOKEN: vault.CREDENTIALS_RUN_WORKER_TOKEN })).toThrow(
    "CREDENTIALS_URL is required",
  );
  expect(() => loadConfig({ ...required, ...vault, CREDENTIALS_RUN_WORKER_TOKEN: "short" })).toThrow(
    "CREDENTIALS_RUN_WORKER_TOKEN is invalid",
  );
});

// fails if: a host that skips the defence against SSRF is taken in production, or the hosts are not read (#384)
it("the Tools' servers allowed over plain HTTP are read, and refused in production", () => {
  expect(loadConfig(required).toolServerAllowedHosts).toEqual([]);
  const development = { ...required, NODE_ENV: "development" };
  expect(
    loadConfig({ ...development, TOOL_SERVER_ALLOWED_HOSTS: "127.0.0.1:4100, localhost:4101" }).toolServerAllowedHosts,
  ).toEqual(["127.0.0.1:4100", "localhost:4101"]);
  expect(() =>
    loadConfig({ ...required, NODE_ENV: "production", TOOL_SERVER_ALLOWED_HOSTS: "127.0.0.1:4100" }),
  ).toThrow("TOOL_SERVER_ALLOWED_HOSTS is invalid");
  expect(() => loadConfig({ ...required, TOOL_SERVER_ALLOWED_HOSTS: "127.0.0.1:4100" })).toThrow(
    "TOOL_SERVER_ALLOWED_HOSTS is invalid",
  );
});

// fails if: the run cannot read a message's files where the Connectors are set, or starts with half of their setting
// (#709 c2b)
it("the Connectors are read with their address and the API's token, both or neither", () => {
  const connectors = {
    CONNECTORS_URL: "http://connectors.internal:3200",
    CONNECTORS_API_TOKEN: "a-token-of-at-least-thirty-two-chars",
  };

  expect(loadConfig(required).connectors).toBeUndefined();
  expect(loadConfig({ ...required, ...connectors }).connectors).toEqual({
    url: "http://connectors.internal:3200",
    token: "a-token-of-at-least-thirty-two-chars",
  });
  expect(() => loadConfig({ ...required, CONNECTORS_URL: connectors.CONNECTORS_URL })).toThrow(
    "CONNECTORS_API_TOKEN is required",
  );
  expect(() => loadConfig({ ...required, CONNECTORS_API_TOKEN: connectors.CONNECTORS_API_TOKEN })).toThrow(
    "CONNECTORS_URL is required",
  );
  expect(() => loadConfig({ ...required, ...connectors, CONNECTORS_API_TOKEN: "short" })).toThrow(
    "CONNECTORS_API_TOKEN is invalid",
  );
  expect(() => loadConfig({ ...required, ...connectors, CONNECTORS_URL: "ftp://connectors.internal" })).toThrow(
    "CONNECTORS_URL is invalid",
  );
  expect(() => loadConfig({ ...required, ...connectors, CONNECTORS_URL: "xhttps://connectors.internal" })).toThrow(
    "CONNECTORS_URL is invalid",
  );
  expect(() => loadConfig({ ...required, ...connectors, CONNECTORS_URL: "httpsx://connectors.internal" })).toThrow(
    "CONNECTORS_URL is invalid",
  );
  expect(
    loadConfig({ ...required, ...connectors, CONNECTORS_URL: "https://connectors.internal" }).connectors?.url,
  ).toBe("https://connectors.internal");
});

// fails if: configuration can enlarge the total prompt beyond 64k
it("refuses a total context ceiling above 64k and accepts the maximum", () => {
  expect(() => loadConfig({ ...required, RUN_CONTEXT_MAX_TOKENS: "64001" })).toThrow(ConfigError);
  expect(loadConfig({ ...required, RUN_CONTEXT_MAX_TOKENS: "64000" }).run.mostContextTokens).toBe(64_000);
});

// fails if: the worker takes a call's turns with the calls off, or leaves them off when asked (#1070, #1217)
it("calls are on only with CALLS=on", () => {
  expect(loadConfig(required).calls).toBeUndefined();
  expect(loadConfig({ ...required, CALLS: "off" }).calls).toBeUndefined();
  expect(loadConfig({ ...required, CALLS: "on" }).calls).toEqual({
    notesModel: "gpt-6-luna",
    proactivity: "speak",
    questionWaitMs: 2_000,
  });
  // #1307: the wait of a question to the group is tuned by its variable.
  expect(loadConfig({ ...required, CALLS: "on", CALL_QUESTION_WAIT_MS: "3500" }).calls?.questionWaitMs).toBe(3_500);
  expect(() => loadConfig({ ...required, CALLS: "on", CALL_QUESTION_WAIT_MS: "-1" })).toThrow(ConfigError);
  expect(() => loadConfig({ ...required, CALLS: "yes" })).toThrow(ConfigError);
});

// fails if: runs go through a gateway configured by half, or a partial set passes in silence (#1225, ADR-0141)
it("reads the LLM gateway from its URL and key, both or neither", () => {
  const gateway = { LLM_GATEWAY_URL: "http://llm-gateway.railway.internal:8080", LLM_GATEWAY_API_KEY: "sk-gw" };

  expect(loadConfig(required).llmGateway).toBeUndefined();
  expect(loadConfig({ ...required, ...gateway }).llmGateway).toEqual({
    url: "http://llm-gateway.railway.internal:8080",
    apiKey: "sk-gw",
  });
  expect(() => loadConfig({ ...required, LLM_GATEWAY_URL: gateway.LLM_GATEWAY_URL })).toThrow(
    "Invalid environment: LLM_GATEWAY_API_KEY is required (the LLM gateway needs its address and its key)",
  );
});

// fails if: the billing multiplier is not read, its default changes silently, a kind's override is lost, or a value
// that would bill below cost (or an absurd one) is accepted (#1313)
it("reads the billing multiplier, 3 by default, with an optional override by kind of use", () => {
  expect(loadConfig(required).billing).toEqual({ multipliers: { text: 3, voice: 3, meeting: 3 } });
  expect(loadConfig({ ...required, BILLING_MULTIPLIER: "2.5", BILLING_MULTIPLIER_VOICE: "3.5" }).billing).toEqual({
    multipliers: { text: 2.5, voice: 3.5, meeting: 2.5 },
  });
  for (const wrong of ["0.9", "0", "-1", "11", "three", "3x"]) {
    expect(() => loadConfig({ ...required, BILLING_MULTIPLIER: wrong })).toThrow(ConfigError);
    expect(() => loadConfig({ ...required, BILLING_MULTIPLIER_MEETING: wrong })).toThrow(ConfigError);
  }
});

// fails if: the switch of credits is read as anything but off or on, or the reservation is not in millicredits
// (ADR-0151)
it("BILLING_ENFORCEMENT is off or on, and the reservation of a Run is read in credits", () => {
  expect(
    loadConfig({
      ...required,
      BILLING_ENFORCEMENT: "on",
      BILLING_RUN_RESERVE_CREDITS: "12",
      BILLING_MULTIPLIER_TEXT: "2",
    }).billingEnforcement,
  ).toEqual({
    enforcement: "on",
    runReserveMillicredits: 12_000,
    workspaceMaxWorkingRuns: 5,
    // #1338: the calls to the model outside a Run are billed at the text multiplier.
    multiplier: 2,
  });
  expect(() => loadConfig({ ...required, BILLING_ENFORCEMENT: "yes" })).toThrow(ConfigError);
  expect(() => loadConfig({ ...required, BILLING_RUN_RESERVE_CREDITS: "0" })).toThrow(ConfigError);
});

// fails if: the worker runs the Runs of open sign-up's Trials without stopping them when their credits end (#1413,
// ADR-0173)
it("refuses open sign-up without billing enforcement", () => {
  expect(() => loadConfig({ ...required, SIGN_UP: "open" })).toThrow("SIGN_UP=open requires BILLING_ENFORCEMENT=on");
  expect(() => loadConfig({ ...required, SIGN_UP: "open", BILLING_ENFORCEMENT: "off" })).toThrow(ConfigError);
  expect(loadConfig({ ...required, SIGN_UP: "open", BILLING_ENFORCEMENT: "on" }).billingEnforcement.enforcement).toBe(
    "on",
  );
  expect(() => loadConfig({ ...required, SIGN_UP: "true" })).toThrow(ConfigError);
  expect(loadConfig({ ...required, BILLING_ENFORCEMENT: "off" }).billingEnforcement.enforcement).toBe("off");
});

// fails if: a production worker starts without saying the sign-up mode, so it could run open sign-up's Trials with
// enforcement off beside an API that opened it (review of #1413); or development needs it
it("in production, SIGN_UP is required; in development it defaults to invite", () => {
  const { SIGN_UP: _, ...withoutSignUp } = required;
  expect(() => loadConfig(withoutSignUp)).toThrow("SIGN_UP is required in production");
  expect(() => loadConfig({ ...withoutSignUp, NODE_ENV: "production" })).toThrow(ConfigError);
  expect(loadConfig({ ...withoutSignUp, NODE_ENV: "development" }).billingEnforcement.enforcement).toBe("off");
});

// fails if: the limit of Runs working at once per workspace is not read, or a limit of none is accepted (ADR-0164)
it("BILLING_WORKSPACE_MAX_WORKING_RUNS sets how many Runs of a workspace work at once, at least one", () => {
  const limit = (value: string) =>
    loadConfig({ ...required, BILLING_WORKSPACE_MAX_WORKING_RUNS: value }).billingEnforcement.workspaceMaxWorkingRuns;
  expect(limit("8")).toBe(8);
  expect(() => limit("0")).toThrow(ConfigError);
});

// fails if: the share of the pool that pauses the Routines is not read, or accepts 0 or more than the pool (#1370)
it("BILLING_VELOCITY_POOL_PERCENT sets the share of the pool spent in an hour that pauses the Routines", () => {
  expect(loadConfig({ ...required, BILLING_VELOCITY_POOL_PERCENT: "35" }).billingVelocityPoolPercent).toBe(35);
  expect(() => loadConfig({ ...required, BILLING_VELOCITY_POOL_PERCENT: "0" })).toThrow();
  expect(() => loadConfig({ ...required, BILLING_VELOCITY_POOL_PERCENT: "101" })).toThrow();
});
