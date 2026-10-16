// The loop that turns a conversation into an agent's reply (#18). The implementation wraps a third-party agent
// library; no type of it appears here, and this port knows nothing of Temporal.

/** What a run sends to the model: the agent's instructions and the Room's messages, each prefixed by its author. */
export type AgentRuntimeInput = {
  systemPrompt: string;
  /** In the Room's order, as `[Name]: text`. The last one is the request. */
  messages: string[];
  /** The model's id as the model providers list it (`agent_version.model`). */
  model: string;
  /** Aborting it stops the call to the model. */
  signal: AbortSignal;
};

/** The usage of every call to the model in one reply, summed. */
export type AgentUsage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  costUsd: number;
};

export type AgentReply = { text: string; usage: AgentUsage };

export type AgentRuntime = {
  /** Resolves with the final text, or throws `AgentRuntimeError` when the model fails. */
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
