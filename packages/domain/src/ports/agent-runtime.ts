// The loop that turns a conversation into an agent's reply (#18). The implementation wraps a third-party agent
// library; no type of it appears here, and this port knows nothing of Temporal.

/**
 * What a run sends to the model: the section of when and where it is and the agent's instructions, and the Room's
 * messages, each prefixed by when it was written and its author.
 */
export type AgentRuntimeInput = {
  workspaceId?: string | undefined;
  systemPrompt: string;
  /** #1028: D, per-run context after the conversation; never part of the reusable system prefix. */
  contextSuffix?: string | undefined;
  /** #1028: sizes only, including oversized A/D; no prompt content may reach telemetry. */
  contextBandTokens?: { fixed: number; snapshot: number; conversation: number; dynamic: number } | undefined;
  /** #315: the estimated tokens of the section of the context in `contextSuffix`, the count the telemetry may keep. */
  contextSectionTokens?: number | undefined;
  /** In the Room's order, as `[Mon 2026-01-05 09:00] [Name]: text`, in UTC. The last one is the request. */
  messages: string[];
  /** The model's id as the model providers list it (`agent_version.model`). */
  model: string;
  /**
   * #1292: how the model is reached (`agent_version.model_access`): `api` never by the subscription; `subscription`, or
   * left out (a version from before #1292, and Agora's own assistance), by the workspace's subscription when it has
   * one for the model, the API key otherwise.
   */
  modelAccess?: "api" | "subscription" | null | undefined;
  /**
   * #1302: how much the model reasons before it answers (`agent_version.reasoning_level`). A model that cannot reason,
   * or not at this level, runs at the nearest level it can. Left out, `off`: Agora's own assistance, as before #1302.
   */
  reasoningLevel?: ReasoningLevel | undefined;
  /** Aborting it stops the call to the model. */
  signal: AbortSignal;
  /**
   * #20: told the usage of each call to the model as it ends, failed ones included, and before any tool it asked for
   * runs (ADR-0036). Answering false stops the reply there: the run reached one of its limits, and those tools do not
   * run.
   */
  afterModelCall: (usage: AgentUsage) => boolean;
  /**
   * #709 (c2b): the images of the request's files, base64, which go with the last message to a model that reads
   * images; a model that does not is told each one's name. Never logged.
   */
  images?: Array<{ name: string; mediaType: string; data: string }> | undefined;
  /**
   * #250: asked after the tools a call asked for ran, before the next call: each one was a step, and a false stops
   * the reply without that call.
   */
  mayCallModelAgain: () => boolean;
  /**
   * ADR-0122: asked at each safe point of the reply, after a call to the model and the tools it asked for ran, before
   * the next call: messages the Room sent to the agent meanwhile (steers), each to go to the model as a person's
   * message. When it gives any, the reply goes on with one more call, even after a call that asked for no tool, so the
   * agent takes them into account. Never rejects; an empty list when there is none.
   */
  takeSteering?: (() => Promise<string[]>) | undefined;
  /**
   * #1121: a call that would have ended the reply went on because of a steer, and its text is part of the reply; told
   * the size of that text, never the text, when the reply ends with nothing to post (a limit, a failure). A pause
   * keeps it in the transcript, for the reply that goes on.
   */
  onUnpostedText?: ((characters: number) => void) | undefined;
  /** #37: told of each event of the model's stream, a sign of life: a stream silent for too long has hung. */
  onProgress: () => void;
  /** ADR-0072: provider timing only; no token text or stream payload crosses this observer. */
  onModelTiming?: ((event: "request" | "token" | "end") => void) | undefined;
  /**
   * #984: what the provider may key its prompt cache and its routing on, the same for every run of an agent version in a workspace:
   * ids, never content. A provider without session caching ignores it.
   */
  sessionId?: string | undefined;
  /** #984: older messages of the Room were left out of `messages` to fit the budget; the telemetry counts it. */
  contextCut?: boolean | undefined;
  /** #761: the most tokens each call to the model may write; without it, the model's own limit. */
  maxOutputTokens?: number | undefined;
  /** #250: what the agent may call while it replies; without it, or empty, the model only writes. */
  tools?: AgentTool[] | undefined;
  /**
   * #1403 (ADR-0167): told how many deferred tools a step loaded, before the call that may use them; only the count
   * reaches the telemetry.
   */
  onToolsLoaded?: ((count: number) => void) | undefined;
  /**
   * #386: the reply goes on from where it paused (`paused`), with `result` as what the call it paused on gave back:
   * the runtime starts from `transcript`, not from `messages`, and makes the next call to the model.
   *
   * #1113 (ADR-0136): with `adapt`, the call it paused on was declined with a reason; `arguments`, those its Tool got
   * (the Room's request); `reason`, the person's words. The model may not end the reply with only text: it is first
   * made to ask for the same Tool again, and only when that attempt is unchanged or impossible may it say why it cannot
   * follow the reason, which is then the reply; a why-not that only restates the decline is refused. Asking for the
   * declined action again unchanged is refused.
   */
  resume?:
    | {
        transcript: AgentTranscript;
        result: string;
        adapt?: { arguments: Record<string, unknown>; reason?: string | undefined } | undefined;
      }
    | undefined;
};

/**
 * #386: a paused reply as the runtime keeps it, a plain JSON value only the runtime reads: the conversation with the
 * model so far, and the call it paused on.
 */
export type AgentTranscript = {
  messages: unknown[];
  pausedCallId: string;
  /** #1028: identifies D so a resume replaces it once; absent on transcripts created before prompt bands. */
  contextSuffixIndex?: number | undefined;
  /** #1121: the text of the calls a steer made go on before the pause, which the reply that goes on posts first. */
  kept?: string[] | undefined;
  /**
   * #1403 (ADR-0167): the names of the deferred tools loaded before the pause, which the reply that goes on declares
   * from its first call. Absent on transcripts from before #1403, and when nothing was loaded.
   */
  loaded?: string[] | undefined;
};

/**
 * #250: a tool the agent decides to call, as many times as it wants within the run's limits. A tool that throws gives
 * the model an error result, and the reply goes on. Its arguments are either strings the model fills, required unless
 * `optional` (#319), or, #384, an object the JSON Schema of an operation of a Tool describes, as its server gave it.
 */
export type AgentTool = TextAgentTool | SchemaAgentTool;

type AgentToolBase = {
  name: string;
  description: string;
  /**
   * #384: what the telemetry may tell of a call of an operation of a Tool: its kind, the Tool's id and the operation's
   * name, both of the workspace's configuration. Without it, the tool's `name` is a name of our code (`search_library`).
   */
  trace?: { kind: "mcp"; toolId: string; operation: string } | undefined;
  /**
   * #1403 (ADR-0167): not declared to the model until a result's `load` names it; from the call after that one on, it
   * stays declared for the rest of the Run, a resume included. Nothing loaded is ever withdrawn in a Run.
   */
  deferred?: true | undefined;
  /**
   * #1404 (ADR-0167): what a call of this deferred tool answers while it is not declared yet, the model having called it
   * by its exact name from the run's instructions: the runtime answers this instead of an unknown tool, and declares
   * what its `load` names from the next call on. Without it, such a call answers as for an unknown tool.
   */
  whenUndeclared?: (() => Promise<AgentToolOutput>) | undefined;
};

type TextAgentTool = AgentToolBase & {
  /** Each argument by name, with what the model is told it is. */
  parameters: Record<string, { description: string; optional?: boolean }>;
  execute(args: Record<string, string>, signal: AbortSignal): Promise<AgentToolOutput>;
};

type SchemaAgentTool = AgentToolBase & {
  /** #384: the JSON Schema of the arguments, an object; the model's arguments are checked against it before a call. */
  inputSchema: Record<string, unknown>;
  execute(args: Record<string, unknown>, signal: AbortSignal): Promise<AgentToolOutput>;
  /**
   * #386 (P4, E5): a write. One per batch of the model's calls: a second is refused with "one action at a time". When
   * its `execute` answers `needs_approval`, the reply pauses there (`paused`), and nothing reached the Tool.
   */
  write?: true | undefined;
};

/**
 * What the model reads back (`content`), and how many results it holds. Only `resultCount`, `search`, `dropped`,
 * `outcome`, `waitedMs`, `recall` and `asOf` may be measured: #319, how many chunks a search asked for and whether it was cut by time;
 * #307, how many results the Room Output Gate left out (G2); #384, how a call of an operation of a Tool ended, a code;
 * #385, how a wait for another run ended, and how long it waited.
 */
export type AgentToolOutput = {
  content: string;
  resultCount: number;
  search?: { topK: number; cutByTime: boolean } | undefined;
  dropped?: number | undefined;
  outcome?: ToolCallOutcome | WaitOutcome | OperationSearchOutcome | ToolRequestOutcome | undefined;
  waitedMs?: number | undefined;
  /** #986: the call read the Room's own history (`agora.memory.recall`), counted by how many messages it gave. */
  recall?: true | undefined;
  /** Whether a memory recall explicitly requested a historical date; never the date itself. */
  asOf?: boolean | undefined;
  /** ADR-0112: closed scope only; no source identifiers or content in metrics. */
  recallScope?: "room" | "my_rooms" | undefined;
  /**
   * #1403 (ADR-0167): the names of deferred tools of the Run to declare to the model from its next call on; a name of no
   * deferred tool, or of one already declared, is ignored.
   */
  load?: string[] | undefined;
};

/**
 * #1404 (ADR-0167): how a search of operations ended: `loaded` (it loaded at least one), `none` (nothing matched),
 * `limit_reached` (what matched would pass the run's limit of loaded operations, or the run's step limit), or
 * `not_available` (what matched exists and is not available in the Room, or the Room's permissions changed).
 */
export type OperationSearchOutcome = "loaded" | "none" | "limit_reached" | "not_available";

/**
 * #1405: how the run's request for a Tool ended: written (`requested`); the agent already waits on one for it
 * (`pending`); an Owner declined it before (`declined`); or nothing the run may ask for is named so, or the Room's
 * permissions changed (`not_available`).
 */
export type ToolRequestOutcome = "requested" | "pending" | "declined" | "not_available";

/**
 * #385: how a wait for another run ended: `answered` (its reply was posted), `ended` (it ended without one), `timeout`
 * (it still worked when the wait's limit passed); or it did not wait: `not_waitable` (a run asked after this one, of
 * another Room, or no run), `permissions_changed` (G0), `limit_reached`, `aborted` (the run was stopped meanwhile).
 */
export type WaitOutcome =
  | "answered"
  | "ended"
  | "timeout"
  | "not_waitable"
  | "permissions_changed"
  | "limit_reached"
  | "aborted";

/**
 * #384: how a call of an operation of a Tool ended. `ok` and `error`: the server answered, with a result or one it
 * says failed; the others did not reach it: `needs_approval` (a write, until #386), `not_available` (the Tool no
 * longer applies in the Room), `permissions_changed` (G0), `limit_reached`, `token_refused` (it answered 401 or 403),
 * `unavailable` (the server or the vault did not answer).
 */
export type ToolCallOutcome =
  | "ok"
  | "error"
  | "needs_approval"
  | "not_available"
  | "permissions_changed"
  | "limit_reached"
  | "token_refused"
  | "forbidden"
  | "rate_limited"
  | "operation_missing"
  | "unavailable";

/** The usage of one call to the model, or of every call in one reply, summed. */
/** #1302: the reasoning levels an agent can run with (glossary: reasoning level). */
export type ReasoningLevel = "off" | "low" | "medium" | "high";

export type AgentUsage = {
  inputTokens: number;
  /** The reasoning tokens included: the provider charges them as output. */
  outputTokens: number;
  /**
   * #1302: the part of `outputTokens` the model spent reasoning, when the provider reports it; only the count, never
   * the reasoning's text (ADR-0014).
   */
  reasoningTokens?: number | undefined;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** ADR-0116: only true when the provider explicitly reported both cache counts, including genuine zeros. */
  cacheUsageKnown?: boolean;
  totalTokens: number;
  /** #1313: priced by Agora's own table (`model-prices.ts`), never by the provider's library. */
  costUsd: number;
  /**
   * #1313: how the call reached the model: by Agora's API key, or by the workspace's subscription (ADR-0076), where
   * `costUsd` is what the same call would cost by API key.
   */
  billingPath?: BillingPath | undefined;
  /** #1313: the version of the price table that priced the call. */
  priceVersion?: string | undefined;
};

/** #1313: the way a call to the model is paid for. */
export type BillingPath = "api" | "subscription";

/**
 * The agent's final text (`finished`), or that `afterModelCall` stopped it before it finished (`stopped`), with no
 * text: nothing of a stopped reply is posted (#20). Or that its signal stopped it (`aborted`, #37), with the text it
 * had written by then and no usage: the provider reports zero for a call cut short, though it charges what it sent.
 */
export type AgentReply =
  | { kind: "finished"; text: string; usage: AgentUsage }
  | { kind: "stopped"; usage: AgentUsage }
  | { kind: "aborted"; text: string }
  /** #386: a write asked for an approval; the reply goes on from `transcript` once it is decided (`resume`). */
  | { kind: "paused"; usage: AgentUsage; transcript: AgentTranscript };

export type AgentRuntime = {
  /** Resolves with the reply, also when its signal aborted it, or throws `AgentRuntimeError` when the model fails. */
  reply(input: AgentRuntimeInput): Promise<AgentReply>;
  /** #709 (c2b): whether `model` sees images; a run fetches an image of its request only for a model that does. */
  readsImages(model: string): boolean;
  /** #984: how many tokens `model` takes in all, by the provider's catalog; undefined for a model it does not list. */
  contextWindow(model: string): number | undefined;
};

/**
 * Why the model could not be reached before any answer of the provider: a closed set, safe to log (ADR-0014), read from
 * the fixed phrases of the runtime's own errors, never from what the provider said.
 */
const AGENT_RUNTIME_FAILURE_REASONS = [
  "credential_read",
  "credential_store",
  "oauth_refresh",
  "oauth_auth",
  "api_key_auth",
  "not_configured",
] as const;
export type AgentRuntimeFailureReason = (typeof AGENT_RUNTIME_FAILURE_REASONS)[number];

export const isAgentRuntimeFailureReason = (reason: unknown): reason is AgentRuntimeFailureReason =>
  AGENT_RUNTIME_FAILURE_REASONS.some((known) => known === reason);

/**
 * The model failed. `retryable` is false when trying again cannot help (the provider refused the request: 400,
 * 401, 404…) and true for what may pass on another try (429, 5xx, the network). The message never carries the
 * conversation (ADR-0014).
 */
export class AgentRuntimeError extends Error {
  override name = "AgentRuntimeError";
  readonly retryable: boolean;
  readonly unavailable: boolean;
  readonly status: number | undefined;
  readonly reason: AgentRuntimeFailureReason | undefined;
  /**
   * #1225 (ADR-0141): for a call through the LLM gateway, where it failed: the gateway itself (down, or refusing the
   * call: its key, a model it has no deployment of) or the provider behind it. `undefined` for a call made directly.
   */
  readonly failedAt: "gateway" | "provider" | undefined;

  constructor(
    message: string,
    options: {
      retryable: boolean;
      status?: number | undefined;
      unavailable?: boolean;
      reason?: AgentRuntimeFailureReason | undefined;
      failedAt?: "gateway" | "provider" | undefined;
    },
  ) {
    super(message);
    this.retryable = options.retryable;
    this.unavailable = options.unavailable ?? false;
    this.status = options.status;
    this.reason = options.reason;
    this.failedAt = options.failedAt;
  }
}
