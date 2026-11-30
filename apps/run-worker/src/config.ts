import { z } from "zod";

// The only file of the run worker that reads environment variables. All configuration arrives through them.

const ms = (fallback: number) => z.coerce.number().int().min(1).max(2_147_483_647).default(fallback);

/** #319: the Core takes between 1 and 100 chunks in a search. */
const topK = z.coerce.number().int().min(1).max(100);

/**
 * #319, ADR-0048: how many chunks a search asks for on each model, as `model=k` separated by commas: Dust's
 * `recommendedTopK` for its large-context models, 32 chunks of up to 512 tokens, 16 384 tokens a search.
 * #1254: every model an agent may run on is named, offered or by subscription. Each has a window of at least
 * 272 000 tokens (pi 1.1.0's listing, 2026-11-23), so 32 is about 6 % of it at most; a model added with a smaller window
 * gets its own value. config.unit.test.ts fails when a model of the catalog is missing here.
 */
const SEARCH_TOP_K_MODELS = [
  // Offered by API key (#1225): 272 000 tokens for OpenAI's, 1 000 000 for Anthropic's and DeepSeek's.
  "gpt-6.2-astra",
  "gpt-6.2-sol",
  "gpt-6.1-terra",
  "gpt-6.1-sol",
  "gpt-6-astra",
  "gpt-6-sol",
  "gpt-6-luna",
  "claude-fable-5-2",
  "claude-opus-5-5",
  "claude-sonnet-5-5",
  "claude-haiku-5-5",
  "deepseek-v4-pro",
  "deepseek-flash",
  // By subscription only (ADR-0076): 272 000 tokens, 400 000 for Codex, 1 000 000 for Sonnet 4.6. #1309: GPT-5.6 Luna
  // left the API key's catalog, not the subscription.
  "gpt-5.6-sol",
  "gpt-5.6-luna",
  "gpt-5.6-terra",
  "gpt-5.5",
  "gpt-5.3-codex",
  "claude-sonnet-4-6",
];
const SEARCH_TOP_K_BY_MODEL = SEARCH_TOP_K_MODELS.map((model) => `${model}=32`).join(",");

/** `model=k,model=k` as a record; a pair that is not one, a k out of range or a model twice is refused. */
const topKByModel = z.string().transform((text, context) => {
  const byModel: Record<string, number> = {};
  for (const pair of text.split(",")) {
    const [model = "", k = "", ...rest] = pair.split("=").map((part) => part.trim());
    const parsed = topK.safeParse(k);
    if (model === "" || rest.length > 0 || !parsed.success || Object.hasOwn(byModel, model)) {
      context.addIssue({ code: "custom", message: "expected model=k pairs, k from 1 to 100, each model once" });
      return z.NEVER;
    }
    byModel[model] = parsed.data;
  }
  return byModel;
});

/**
 * #1313: how many times what a use costs Agora it is billed, from 1 (at cost) to 10; a plain decimal number, so "3x"
 * or "1e1" is refused rather than coerced.
 */
const multiplier = z
  .string()
  .regex(/^\d+(\.\d+)?$/, "a number from 1 to 10")
  .transform(Number)
  .pipe(z.number().min(1).max(10));

const WorkerEnv = z.object({
  SUBSCRIPTION_CREDENTIALS_DIR: z.string().min(1).optional(),
  CODEX_OAUTH_CREDENTIAL: z.string().min(1).optional(),
  ANTHROPIC_OAUTH_CREDENTIAL: z.string().min(1).optional(),
  SUBSCRIPTION_WORKSPACE_IDS: z
    .string()
    .default("")
    .transform((value) =>
      value
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  /** ADR-0004: the worker and the API are one service for data, through @agora/domain: the same database. */
  API_DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  /** `host:port` of Temporal: the local development server, or Temporal Cloud's (ADR-0021). */
  TEMPORAL_ADDRESS: z.string().min(1).default("localhost:7233"),
  TEMPORAL_NAMESPACE: z.string().min(1).default("default"),
  /** Temporal Cloud's API key; it turns TLS on. Unset only for the local development server. */
  TEMPORAL_API_KEY: z.string().min(1).optional(),
  /** The key of the model provider; the worker refuses to start without it. */
  OPENAI_API_KEY: z.string().min(1),
  /** An endpoint that speaks OpenAI's API in its place; unset, OpenAI's own. */
  OPENAI_BASE_URL: z.url({ protocol: /^https?$/ }).optional(),
  /**
   * #1225 (ADR-0141): the LLM gateway and Agora's key in it. With both, the catalog's models by API key go through it;
   * with neither, to OpenAI directly with OPENAI_API_KEY.
   */
  LLM_GATEWAY_URL: z.url({ protocol: /^https?$/ }).optional(),
  LLM_GATEWAY_API_KEY: z.string().min(1).optional(),
  MEMORY_MAINTENANCE_MODEL: z
    .string()
    .regex(/^[\w.\-:/]+$/)
    .default("gpt-6-luna"),
  /**
   * #1313 (founder, 2026-11-24): the billing multiplier over what a use costs Agora, 3 to start, reviewed in 90 days.
   * Each kind of use may override it. Read and validated only: no credit is debited yet.
   */
  BILLING_MULTIPLIER: multiplier.default(3),
  /**
   * #1332 (ADR-0151): `on`, a Run is refused or stopped when its workspace runs out of credits; `off` (the default), every
   * use is still debited, in shadow, and nothing is refused. Turning it on in staging is the founder's decision.
   */
  BILLING_ENFORCEMENT: z.enum(["off", "on"]).default("off"),
  /**
   * #1413 (ADR-0173): the API's sign-up mode, read here only to refuse `open` without `BILLING_ENFORCEMENT=on`: the
   * Trials of strangers run their Runs on this worker, and only enforcement stops them when the credits end. Required in
   * production (review of #1413): a worker that left it out would run beside an API that opened sign-up.
   */
  SIGN_UP: z.enum(["invite", "open"]).optional(),
  /** #1332 (ADR-0151): the credits a Run holds from its admission to its end: about a typical call (discovery §3.3). */
  BILLING_RUN_RESERVE_CREDITS: z.coerce.number().int().min(1).max(1_000).default(5),
  /**
   * #1369 (ADR-0164): how many Runs of a workspace with a plan of its own work at once, with the switch on; the others
   * wait queued. It bounds how far below zero the balance goes (ADR-0151): this many Runs, one call each.
   */
  BILLING_WORKSPACE_MAX_WORKING_RUNS: z.coerce.number().int().min(1).max(100).default(5),
  /**
   * #1370 (ADR-0165): the share of the cycle's pool, in percent, that a workspace with the switch on spends within an
   * hour before its Routines pause until an Owner resumes them.
   */
  BILLING_VELOCITY_POOL_PERCENT: z.coerce.number().int().min(1).max(100).default(20),
  BILLING_MULTIPLIER_TEXT: multiplier.optional(),
  BILLING_MULTIPLIER_VOICE: multiplier.optional(),
  BILLING_MULTIPLIER_MEETING: multiplier.optional(),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  /**
   * #1351 (ADR-0160): the API's Resend key and sender, for the credit warnings the Run Worker emails. Without them the
   * warnings are only logged, without address nor text.
   */
  RESEND_API_KEY: z.string().min(1).optional(),
  RESEND_FROM: z
    .string()
    .regex(/^(?:[^<>]+ <[^<>@\s]+@[^<>@\s]+\.[^<>@\s]+>|[^<>@\s]+@[^<>@\s]+\.[^<>@\s]+)$/, "not an email sender")
    .optional(),
  /**
   * ADR-0124: the same VAPID pair and contact as the API's: the Run Worker sends the browser notification of an
   * approval it asks for. Without them none; in development, the same derived pair as the API's.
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
   * #302: the OpenAI model of the Output Checker, which scores each reply posted with sources, in shadow (ADR-0057).
   * Unset, the checker is off: nothing is called and nothing is recorded.
   */
  OUTPUT_CHECKER_MODEL: z
    .string()
    .regex(/^[\w.\-:/]+$/)
    .optional(),
  /**
   * #1217: the calls inside a Room, where the API has the call media (`LIVEKIT_*`): `on` takes their turns (the
   * participation gate, the agents' replies, the notes at the end); off, the worker registers no call's workflow.
   * The agents' voice is the voice bridge's, not the worker's.
   */
  CALLS: z.enum(["on", "off"]).default("off"),
  /**
   * #1328 (ADR-0117): the model of the turn's judge, which tells, in a Room's chat and in a call, whether a line no
   * agent was named in is to the agents (and which one answers) or between people. Small and fast: it is paid in the
   * conversation's latency.
   */
  TURN_JUDGE_MODEL: z
    .string()
    .regex(/^[\w.\-:/]+$/)
    .default("gpt-6-luna"),
  /**
   * ADR-0168: the model that classifies an operation of a Tool no rule classified (read, write or sensitive). Small
   * and cheap: it reads one name and one description, and its answer is cached.
   */
  TOOL_OPERATION_JUDGE_MODEL: z
    .string()
    .regex(/^[\w.\-:/]+$/)
    .default("gpt-6-luna"),
  /** #1043: the model that writes a call's notes (summary, decisions, tasks, open questions) when it ends. */
  CALL_NOTES_MODEL: z
    .string()
    .regex(/^[\w.\-:/]+$/)
    .default("gpt-6-luna"),
  /** ADR-0117: how the agents enter a call uncalled. */
  CALL_PROACTIVITY: z.enum(["speak", "raise_hand", "off"]).default("speak"),
  /** #1307 (ADR-0117): how long a question to the group in a call waits for a person to answer before an agent does. */
  CALL_QUESTION_WAIT_MS: z.coerce.number().int().min(0).max(60_000).default(2_000),
  /**
   * #302: how long one call to the Output Checker may take; past it the call is aborted, and on the second attempt
   * recorded as failed with `timeout`. Under the 10 s of its activity (`OUTPUT_CHECK_TIMEOUT` of the workflow), so the
   * failure is recorded before Temporal gives the attempt up.
   */
  OUTPUT_CHECKER_TIMEOUT_MS: z.coerce.number().int().min(1).max(9_000).default(8_000),
  /**
   * #250: the Core's internal address and this worker's token for it (ADR-0042), named `run-worker` in its
   * CORE_CALLER_TOKENS: the agent's search goes there. Without them the worker starts, and a search fails, which the
   * model hears as a failed tool.
   */
  CORE_URL: z.url({ protocol: /^https?$/ }).optional(),
  CORE_RUN_WORKER_TOKEN: z.string().min(32).optional(),
  /**
   * #709 (c2b): the Connectors' internal address and the API's token for them (ADR-0044, ADR-0081): a run reads the
   * files of the message that called its agent there. Without them the worker starts, and a file reads as not
   * available now.
   */
  CONNECTORS_URL: z.url({ protocol: /^https?$/ }).optional(),
  CONNECTORS_API_TOKEN: z.string().min(32).optional(),
  /** #384: where the worker runs; a default of production, so an image that forgets it is held to its rules. */
  NODE_ENV: z.enum(["development", "test", "production"]).default("production"),
  /**
   * #384 (ADR-0063, ADR-0064): the vault's internal address and this worker's token for it, named `run-worker` in its
   * CREDENTIALS_CALLER_TOKENS: an operation of a Tool reads its token there. Without them the worker starts, and every
   * call of an operation tells the agent the Tool did not answer.
   */
  CREDENTIALS_URL: z.url({ protocol: /^https?$/ }).optional(),
  CREDENTIALS_RUN_WORKER_TOKEN: z.string().min(32).optional(),
  /**
   * #384: the hosts of Tools' MCP servers the worker may call over plain HTTP on a private address, `host:port`,
   * separated by commas, as the API's (ADR-0063): the fake Linear of development. Only with NODE_ENV=development.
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
  // #18, items 9 and 11: starting values, to calibrate. Temporal hands a cancellation to an activity only in the
  // answer to a heartbeat, so the time to stop is up to the longer of the two heartbeat intervals.
  RUN_HEARTBEAT_INTERVAL_MS: ms(2_000),
  RUN_HEARTBEAT_TIMEOUT_MS: ms(30_000),
  RUN_MAX_HEARTBEAT_THROTTLE_MS: ms(2_000),
  // #385: longer than a wait for another run (RUN_WAIT_MAX_MS), which happens inside the model's turn.
  RUN_MODEL_TIMEOUT_MS: ms(1_200_000),
  // #37, item 4: a stream of the model silent this long has hung; the call is aborted and the attempt retried. A
  // starting value, to calibrate: reasoning models stay silent for long stretches before they write.
  RUN_STREAM_IDLE_TIMEOUT_MS: ms(60_000),
  // #20 decision: 4 attempts, the wait doubling from 2 seconds (2, 4, 8 s), for a failure of the provider for now.
  RUN_MODEL_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(100).default(4),
  RUN_MODEL_RETRY_INITIAL_MS: ms(2_000),
  // #20: a run's limits, starting values to calibrate. A step is one call to the model; active time is the time spent
  // in the model's turn, not the waits between its attempts.
  RUN_MAX_STEPS: z.coerce.number().int().min(1).max(10_000).default(64),
  RUN_MAX_ACTIVE_MS: ms(1_800_000),
  // #305 (P2 of epic #3): how many times a run generates its reply again when the Room's permissions changed while it
  // worked, or (#308) its reply cited outside the Room's slices, within the same limits; past them, it ends failed with
  // `permissions_changed` or `held_by_gate`.
  RUN_PERMISSIONS_MAX_REDOS: z.coerce.number().int().min(0).max(10).default(2),
  // In dollars here, a whole number of millionths of a dollar from then on (ADR-0036). Rounded here and not by the
  // domain's helper: `instrument.ts` loads this file before the worker, and importing @agora/domain would load `pg`
  // before its instrumentation.
  RUN_MAX_COST_USD: z.coerce
    .number()
    .positive()
    .max(10_000)
    .default(5)
    .transform((usd) => Math.round(usd * 1_000_000)),
  /**
   * #22: past this cost in a day (UTC), summed over the runs a workspace asked for that day, the worker logs the
   * alert "workspace daily run cost above threshold", once a day for each workspace. In dollars here, millionths
   * from then on (ADR-0036). A starting value, to calibrate.
   */
  RUN_DAILY_COST_ALERT_USD: z.coerce
    .number()
    .positive()
    .max(1_000_000)
    .default(20)
    .transform((usd) => Math.round(usd * 1_000_000)),
  /** #20, item 6: the safety net of a run's whole time, longer than its active time; past it the run fails. */
  RUN_MAX_DURATION_MS: ms(2_700_000),
  /** #1028: C, the conversation band; independent of the provider catalog. */
  RUN_CONTEXT_TOKENS: z.coerce.number().int().min(1).default(10_000),
  /** #1028: total text budget for A+B+C+D, with the triggering request preserved even above it. */
  RUN_CONTEXT_MAX_TOKENS: z.coerce.number().int().min(1).max(64_000).default(32_000),
  /** #984: the most tokens each call of a run to the model may write; unset, the model's own limit. */
  RUN_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(1).optional(),
  /**
   * #319: how many chunks a search asks for on a model RUN_SEARCH_TOP_K_BY_MODEL does not name: half of what the
   * known ones get, as Dust gives 16 to its model of small context (ADR-0048).
   */
  RUN_SEARCH_TOP_K: topK.default(16),
  RUN_SEARCH_TOP_K_BY_MODEL: topKByModel.prefault(SEARCH_TOP_K_BY_MODEL),
  /**
   * #383 (P1 of epic #4): how many runs work at once in a Room; the next waits queued in the Room's schedule. A run
   * that waits for an approval does not count.
   */
  ROOM_MAX_ACTIVE_RUNS: z.coerce.number().int().min(1).max(100).default(3),
  /** ADR-0123: a Routine's request goes through the same caps as a person's message (#383), as the API reads them. */
  MESSAGE_MAX_AGENTS: z.coerce.number().int().min(1).max(100).default(3),
  AGENT_MAX_QUEUED_RUNS: z.coerce.number().int().min(1).max(1_000).default(5),
  /**
   * #383, the review's first round: how often the Room's schedule asks the runs it no longer hears ending (started
   * before it continued as new) whether they are still open, while it holds one of them.
   */
  ROOM_SCHEDULE_CHECK_INTERVAL_MS: ms(60_000),
  /**
   * #386 (P9 of epic #4): how long an approval a run asked the Room for may wait for its decision; past it, it expires,
   * which counts as declined. 24 hours; shorter for the demonstration (P15).
   */
  APPROVAL_TTL_MS: ms(86_400_000),
  /**
   * #386: a decision the run still has not heard this long after it was taken is told to it again, checked this often:
   * the API tells it right after the commit, and that can be lost.
   */
  APPROVAL_RESEND_AFTER_MS: ms(10_000),
  APPROVAL_RESEND_CHECK_INTERVAL_MS: ms(10_000),
  /**
   * #385 (P2 of epic #4): how often a run waiting for another run (`wait_for_run`) reads whether it ended, and for how
   * long at most; past it, the run goes on without the other. The wait counts in the run's active time.
   */
  RUN_WAIT_POLL_MS: ms(2_000),
  RUN_WAIT_MAX_MS: ms(600_000),
  /** A run queued or working longer than this raises the alert "run stuck". */
  RUN_STUCK_AFTER_MS: ms(600_000),
  RUN_STUCK_CHECK_INTERVAL_MS: ms(60_000),
  /**
   * #1116: a run still working this long after it began ends failed, with `timeout`: far past RUN_MAX_DURATION_MS and
   * the approval's TTL, its workflow is lost and nothing else ends it. Checked before each "run stuck" sweep.
   */
  RUN_ABANDONED_AFTER_MS: ms(604_800_000),
  /**
   * ADR-0034: a run still queued this long after it was asked for, with no workflow, is launched again. Longer than
   * the API's own launch takes, so the sweep does not race it for nothing.
   */
  RUN_RELAUNCH_AFTER_MS: ms(5_000),
  RUN_RELAUNCH_CHECK_INTERVAL_MS: ms(5_000),
  /**
   * #1270 (ADR-0144): a call in an external meeting whose meeting gateway has not reported on it this long (from the
   * call's start when it never did), and whose request no longer waits in the queue, is ended by the system with
   * `meeting_failed`; checked this often. Longer than the gateway's own report window (60 s), so a live gateway is never
   * taken for gone; at most a day, as long as the queue keeps when the gateway last reported. The check, at most hourly.
   */
  CALL_GATEWAY_QUIET_AFTER_MS: z.coerce.number().int().min(120_000).max(86_400_000).default(300_000),
  CALL_GATEWAY_CHECK_INTERVAL_MS: z.coerce.number().int().min(1).max(3_600_000).default(60_000),
  /**
   * ADR-0152: the days a plan stays past due after a payment failed before it is held; the grace sweep runs with the
   * credit sweep, hourly. 7 to start (issue #1335), up to 90.
   */
  BILLING_GRACE_DAYS: z.coerce.number().int().min(0).max(90).default(7),
  /**
   * ADR-0161: Stripe's secret key, with which the automatic top-up's sweep charges the saved card; without it the sweep
   * does not run. Only a test key (`sk_test_…` or `rk_test_…`), as in the API (ADR-0150): live mode is the founder's
   * decision.
   */
  STRIPE_SECRET_KEY: z
    .string()
    .regex(/^(sk|rk)_test_/, { error: "only a Stripe test key (sk_test_… or rk_test_…) for now" })
    .optional(),
  /** How long a shutdown waits for activities in flight before cancelling them; 0 hands them to another worker. */
  SHUTDOWN_GRACE_MS: z.coerce.number().int().min(0).max(2_147_483_647).default(0),
});

export type Env = Record<string, string | undefined>;

export class ConfigError extends Error {
  override name = "ConfigError";
}

/** #709 (c2b): the Connectors' address and token, both or neither. */
function connectorsOf(url: string | undefined, token: string | undefined) {
  if (url === undefined && token === undefined) return undefined;
  if (url === undefined || token === undefined) {
    const missing = url === undefined ? "CONNECTORS_URL" : "CONNECTORS_API_TOKEN";
    throw new ConfigError(
      `Invalid environment: ${missing} is required (the Connectors need their address and the token)`,
    );
  }
  return { url, token };
}

export function loadConfig(env: Env = process.env) {
  // A variable set to an empty string counts as missing.
  const present = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined && value !== ""));
  const result = WorkerEnv.safeParse(present);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => {
      const name = String(issue.path[0]);
      return name in present ? `${name} is invalid (${issue.message})` : `${name} is required`;
    });
    throw new ConfigError(`Invalid environment: ${problems.join("; ")}`);
  }
  const parsed = result.data;
  if (parsed.SIGN_UP === undefined && parsed.NODE_ENV === "production") {
    throw new ConfigError("Invalid environment: SIGN_UP is required in production, as on the API (ADR-0173)");
  }
  if (parsed.SIGN_UP === "open" && parsed.BILLING_ENFORCEMENT !== "on") {
    throw new ConfigError("Invalid environment: SIGN_UP=open requires BILLING_ENFORCEMENT=on (ADR-0173)");
  }
  if (parsed.RESEND_API_KEY !== undefined && parsed.RESEND_FROM === undefined) {
    throw new ConfigError("Invalid environment: RESEND_FROM is invalid (Resend needs a sender)");
  }
  const subscriptions = parsed.SUBSCRIPTION_CREDENTIALS_DIR
    ? {
        codex: parsed.CODEX_OAUTH_CREDENTIAL,
        anthropic: parsed.ANTHROPIC_OAUTH_CREDENTIAL,
        workspaceIds: parsed.SUBSCRIPTION_WORKSPACE_IDS,
        directory: parsed.SUBSCRIPTION_CREDENTIALS_DIR,
      }
    : undefined;
  if ((parsed.CODEX_OAUTH_CREDENTIAL || parsed.ANTHROPIC_OAUTH_CREDENTIAL) && !subscriptions) {
    throw new ConfigError("Invalid environment: SUBSCRIPTION_CREDENTIALS_DIR is required");
  }
  if ((parsed.LLM_GATEWAY_URL === undefined) !== (parsed.LLM_GATEWAY_API_KEY === undefined)) {
    const missing = parsed.LLM_GATEWAY_URL === undefined ? "LLM_GATEWAY_URL" : "LLM_GATEWAY_API_KEY";
    throw new ConfigError(
      `Invalid environment: ${missing} is required (the LLM gateway needs its address and its key)`,
    );
  }
  if ((parsed.CORE_URL === undefined) !== (parsed.CORE_RUN_WORKER_TOKEN === undefined)) {
    const missing = parsed.CORE_URL === undefined ? "CORE_URL" : "CORE_RUN_WORKER_TOKEN";
    throw new ConfigError(`Invalid environment: ${missing} is required (the Core needs its address and the token)`);
  }
  if ((parsed.CREDENTIALS_URL === undefined) !== (parsed.CREDENTIALS_RUN_WORKER_TOKEN === undefined)) {
    const missing = parsed.CREDENTIALS_URL === undefined ? "CREDENTIALS_URL" : "CREDENTIALS_RUN_WORKER_TOKEN";
    throw new ConfigError(`Invalid environment: ${missing} is required (the vault needs its address and the token)`);
  }
  // Stricter than the API's: the worker has no tests of its own that start it in "test", so only development may.
  if (parsed.TOOL_SERVER_ALLOWED_HOSTS.length > 0 && parsed.NODE_ENV !== "development") {
    throw new ConfigError(
      "Invalid environment: TOOL_SERVER_ALLOWED_HOSTS is invalid (a host that skips the defence against SSRF is for development only)",
    );
  }
  if ((parsed.VAPID_PUBLIC_KEY === undefined) !== (parsed.VAPID_PRIVATE_KEY === undefined)) {
    throw new ConfigError("Invalid environment: VAPID_PRIVATE_KEY is invalid (the VAPID keys go in pairs)");
  }
  if (parsed.RUN_MAX_DURATION_MS <= parsed.RUN_MAX_ACTIVE_MS) {
    throw new ConfigError(
      "Invalid environment: RUN_MAX_DURATION_MS is invalid (it must be longer than RUN_MAX_ACTIVE_MS)",
    );
  }
  // #1116: a run that waited for an approval to its TTL and then used its whole time is still alive at this sum.
  if (parsed.RUN_ABANDONED_AFTER_MS <= parsed.RUN_MAX_DURATION_MS + parsed.APPROVAL_TTL_MS) {
    throw new ConfigError(
      "Invalid environment: RUN_ABANDONED_AFTER_MS is invalid (it must be longer than RUN_MAX_DURATION_MS plus APPROVAL_TTL_MS)",
    );
  }
  if (parsed.RUN_MODEL_TIMEOUT_MS <= parsed.RUN_WAIT_MAX_MS) {
    throw new ConfigError(
      "Invalid environment: RUN_MODEL_TIMEOUT_MS is invalid (it must be longer than RUN_WAIT_MAX_MS, as the wait for another run happens in the model's turn)",
    );
  }
  return {
    databaseUrl: parsed.API_DATABASE_URL,
    ...(subscriptions && { subscriptions }),
    redisUrl: parsed.REDIS_URL,
    temporal: {
      address: parsed.TEMPORAL_ADDRESS,
      namespace: parsed.TEMPORAL_NAMESPACE,
      apiKey: parsed.TEMPORAL_API_KEY,
    },
    openai: { apiKey: parsed.OPENAI_API_KEY, baseUrl: parsed.OPENAI_BASE_URL },
    ...(parsed.LLM_GATEWAY_URL &&
      parsed.LLM_GATEWAY_API_KEY && {
        llmGateway: { url: parsed.LLM_GATEWAY_URL, apiKey: parsed.LLM_GATEWAY_API_KEY },
      }),
    billing: {
      multipliers: {
        text: parsed.BILLING_MULTIPLIER_TEXT ?? parsed.BILLING_MULTIPLIER,
        voice: parsed.BILLING_MULTIPLIER_VOICE ?? parsed.BILLING_MULTIPLIER,
        meeting: parsed.BILLING_MULTIPLIER_MEETING ?? parsed.BILLING_MULTIPLIER,
      },
    },
    memoryMaintenanceModel: parsed.MEMORY_MAINTENANCE_MODEL,
    turnJudgeModel: parsed.TURN_JUDGE_MODEL,
    toolOperationJudgeModel: parsed.TOOL_OPERATION_JUDGE_MODEL,
    outputCheckerModel: parsed.OUTPUT_CHECKER_MODEL,
    calls:
      parsed.CALLS === "on"
        ? {
            notesModel: parsed.CALL_NOTES_MODEL,
            proactivity: parsed.CALL_PROACTIVITY,
            questionWaitMs: parsed.CALL_QUESTION_WAIT_MS,
          }
        : undefined,
    // ADR-0151: 1 credit is 1,000 millicredits (ADR-0146).
    billingEnforcement: {
      enforcement: parsed.BILLING_ENFORCEMENT,
      runReserveMillicredits: parsed.BILLING_RUN_RESERVE_CREDITS * 1_000,
      workspaceMaxWorkingRuns: parsed.BILLING_WORKSPACE_MAX_WORKING_RUNS,
      // #1338: the calls to the model outside a Run are text uses, billed at the text multiplier.
      multiplier: parsed.BILLING_MULTIPLIER_TEXT ?? parsed.BILLING_MULTIPLIER,
    },
    agentRequestCaps: { messageMaxAgents: parsed.MESSAGE_MAX_AGENTS, agentMaxQueuedRuns: parsed.AGENT_MAX_QUEUED_RUNS },
    resend:
      parsed.RESEND_API_KEY && parsed.RESEND_FROM
        ? { apiKey: parsed.RESEND_API_KEY, from: parsed.RESEND_FROM }
        : undefined,
    // ADR-0124: "development" asks for the derived pair, only there.
    vapid:
      parsed.VAPID_PUBLIC_KEY && parsed.VAPID_PRIVATE_KEY
        ? { publicKey: parsed.VAPID_PUBLIC_KEY, privateKey: parsed.VAPID_PRIVATE_KEY, subject: parsed.VAPID_SUBJECT }
        : parsed.NODE_ENV === "development"
          ? ("development" as const)
          : undefined,
    core:
      parsed.CORE_URL && parsed.CORE_RUN_WORKER_TOKEN
        ? { url: parsed.CORE_URL, token: parsed.CORE_RUN_WORKER_TOKEN }
        : undefined,
    connectors: connectorsOf(parsed.CONNECTORS_URL, parsed.CONNECTORS_API_TOKEN),
    credentials:
      parsed.CREDENTIALS_URL && parsed.CREDENTIALS_RUN_WORKER_TOKEN
        ? { url: parsed.CREDENTIALS_URL, token: parsed.CREDENTIALS_RUN_WORKER_TOKEN }
        : undefined,
    toolServerAllowedHosts: parsed.TOOL_SERVER_ALLOWED_HOSTS,
    logLevel: parsed.LOG_LEVEL,
    maxHeartbeatThrottleMs: parsed.RUN_MAX_HEARTBEAT_THROTTLE_MS,
    shutdownGraceMs: parsed.SHUTDOWN_GRACE_MS,
    stuck: {
      afterMs: parsed.RUN_STUCK_AFTER_MS,
      checkEveryMs: parsed.RUN_STUCK_CHECK_INTERVAL_MS,
      abandonedAfterMs: parsed.RUN_ABANDONED_AFTER_MS,
    },
    relaunch: { afterMs: parsed.RUN_RELAUNCH_AFTER_MS, checkEveryMs: parsed.RUN_RELAUNCH_CHECK_INTERVAL_MS },
    approvalResend: {
      afterMs: parsed.APPROVAL_RESEND_AFTER_MS,
      checkEveryMs: parsed.APPROVAL_RESEND_CHECK_INTERVAL_MS,
    },
    billingGraceMs: parsed.BILLING_GRACE_DAYS * 24 * 60 * 60 * 1000,
    billingVelocityPoolPercent: parsed.BILLING_VELOCITY_POOL_PERCENT,
    stripeSecretKey: parsed.STRIPE_SECRET_KEY ?? null,
    meetingGatewaySweep: {
      quietForMs: parsed.CALL_GATEWAY_QUIET_AFTER_MS,
      checkEveryMs: parsed.CALL_GATEWAY_CHECK_INTERVAL_MS,
    },
    run: {
      heartbeatIntervalMs: parsed.RUN_HEARTBEAT_INTERVAL_MS,
      heartbeatTimeoutMs: parsed.RUN_HEARTBEAT_TIMEOUT_MS,
      modelTimeoutMs: parsed.RUN_MODEL_TIMEOUT_MS,
      streamIdleTimeoutMs: parsed.RUN_STREAM_IDLE_TIMEOUT_MS,
      modelMaxAttempts: parsed.RUN_MODEL_MAX_ATTEMPTS,
      modelRetryInitialMs: parsed.RUN_MODEL_RETRY_INITIAL_MS,
      contextTokens: parsed.RUN_CONTEXT_TOKENS,
      mostContextTokens: parsed.RUN_CONTEXT_MAX_TOKENS,
      maxOutputTokens: parsed.RUN_MAX_OUTPUT_TOKENS,
      searchTopK: { fallback: parsed.RUN_SEARCH_TOP_K, byModel: parsed.RUN_SEARCH_TOP_K_BY_MODEL },
      limits: {
        maxSteps: parsed.RUN_MAX_STEPS,
        maxActiveMs: parsed.RUN_MAX_ACTIVE_MS,
        maxCostMicroUsd: parsed.RUN_MAX_COST_USD,
      },
      maxDurationMs: parsed.RUN_MAX_DURATION_MS,
      permissionsMaxRedos: parsed.RUN_PERMISSIONS_MAX_REDOS,
      // #386: the workflow waits this long for an approval's decision, from the settings recorded in its history.
      approvalTtlMs: parsed.APPROVAL_TTL_MS,
      // #383: read by the Room's schedule from the settings recorded in its history.
      roomMaxActiveRuns: parsed.ROOM_MAX_ACTIVE_RUNS,
      roomScheduleCheckMs: parsed.ROOM_SCHEDULE_CHECK_INTERVAL_MS,
      runWait: { pollMs: parsed.RUN_WAIT_POLL_MS, maxMs: parsed.RUN_WAIT_MAX_MS },
      dailyCostAlertMicroUsd: parsed.RUN_DAILY_COST_ALERT_USD,
      // #1321 (ADR-0148): the multiplier of text uses in force, which each usage event of a Run's call records.
      billingMultiplier: parsed.BILLING_MULTIPLIER_TEXT ?? parsed.BILLING_MULTIPLIER,
      // #302: off without a model; the workflow reads it from the settings recorded in its history.
      outputCheck:
        parsed.OUTPUT_CHECKER_MODEL === undefined ? undefined : { timeoutMs: parsed.OUTPUT_CHECKER_TIMEOUT_MS },
    },
  };
}

/** How a run is executed: the part of the configuration the workflow and its activities follow. */
export type RunSettings = ReturnType<typeof loadConfig>["run"];

/**
 * Read by the telemetry entry (`instrument.ts`), before the worker loads. Without an OTLP endpoint nothing is
 * exported (development and tests); the exporters read the endpoint and the credential themselves, from the standard
 * variables (ADR-0033).
 */
export function loadTelemetryConfig(env: Env = process.env) {
  const endpoint = env.OTEL_EXPORTER_OTLP_ENDPOINT ?? "";
  return { enabled: endpoint !== "" && env.OTEL_SDK_DISABLED !== "true" };
}
