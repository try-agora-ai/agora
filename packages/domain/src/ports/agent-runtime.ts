// The loop that turns a conversation into an agent's reply (#18). The implementation wraps a third-party agent
// library; no type of it appears here, and this port knows nothing of Temporal.

/**
 * What a run sends to the model: the section of when and where it is and the agent's instructions, and the Room's
 * messages, each prefixed by when it was written and its author.
 */
export type AgentRuntimeInput = {
  systemPrompt: string;
  /** #315: the estimated tokens of the section of the context in `systemPrompt`, the count the telemetry may keep. */
  contextSectionTokens?: number | undefined;
  /** In the Room's order, as `[Mon 2026-01-05 09:00] [Name]: text`, in UTC. The last one is the request. */
  messages: string[];
  /** The model's id as the model providers list it (`agent_version.model`). */
  model: string;
  /** Aborting it stops the call to the model. */
  signal: AbortSignal;
  /**
   * #20: told the usage of each call to the model as it ends, failed ones included, and before any tool it asked for
   * runs (ADR-0036). Answering false stops the reply there: the run reached one of its limits, and those tools do not
   * run.
   */
  afterModelCall: (usage: AgentUsage) => boolean;
  /**
   * #250: asked after the tools a call asked for ran, before the next call: each one was a step, and a false stops
   * the reply without that call.
   */
  mayCallModelAgain: () => boolean;
  /** #37: told of each event of the model's stream, a sign of life: a stream silent for too long has hung. */
  onProgress: () => void;
  /** #250: what the agent may call while it replies; without it, or empty, the model only writes. */
  tools?: AgentTool[] | undefined;
};

/**
 * #250: a tool the agent decides to call, as many times as it wants within the run's limits. Its arguments are
 * strings the model fills, required unless `optional` (#319). A tool that throws gives the model an error result, and
 * the reply goes on.
 */
export type AgentTool = {
  name: string;
  description: string;
  /** Each argument by name, with what the model is told it is. */
  parameters: Record<string, { description: string; optional?: boolean }>;
  execute(args: Record<string, string>, signal: AbortSignal): Promise<AgentToolOutput>;
};

/**
 * What the model reads back (`content`), and how many results it holds. Only `resultCount`, `search` and `dropped`
 * may be measured: #319, how many chunks a search asked for and whether it was cut by time; #307, how many results
 * the Room Output Gate left out (G2).
 */
export type AgentToolOutput = {
  content: string;
  resultCount: number;
  search?: { topK: number; cutByTime: boolean } | undefined;
  dropped?: number | undefined;
};

/** The usage of one call to the model, or of every call in one reply, summed. */
export type AgentUsage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  costUsd: number;
};

/**
 * The agent's final text (`finished`), or that `afterModelCall` stopped it before it finished (`stopped`), with no
 * text: nothing of a stopped reply is posted (#20). Or that its signal stopped it (`aborted`, #37), with the text it
 * had written by then and no usage: the provider reports zero for a call cut short, though it charges what it sent.
 */
export type AgentReply =
  | { kind: "finished"; text: string; usage: AgentUsage }
  | { kind: "stopped"; usage: AgentUsage }
  | { kind: "aborted"; text: string };

export type AgentRuntime = {
  /** Resolves with the reply, also when its signal aborted it, or throws `AgentRuntimeError` when the model fails. */
  reply(input: AgentRuntimeInput): Promise<AgentReply>;
};

/**
 * The model failed. `retryable` is false when trying again cannot help (the provider refused the request: 400,
 * 401, 404…) and true for what may pass on another try (429, 5xx, the network). The message never carries the
 * conversation (ADR-0014).
 */
export class AgentRuntimeError extends Error {
  override name = "AgentRuntimeError";
  readonly retryable: boolean;
  readonly status: number | undefined;

  constructor(message: string, options: { retryable: boolean; status?: number | undefined }) {
    super(message);
    this.retryable = options.retryable;
    this.status = options.status;
  }
}
