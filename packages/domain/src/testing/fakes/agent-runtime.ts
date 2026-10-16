import {
  type AgentReply,
  type AgentRuntime,
  AgentRuntimeError,
  type AgentRuntimeInput,
} from "../../ports/agent-runtime.ts";

type Step =
  | { kind: "reply"; reply: AgentReply }
  | { kind: "fail"; error: AgentRuntimeError }
  /** Generates until its signal is aborted, then fails as the real runtime does after an abort. */
  | { kind: "endless" };

/** The model's loop faked: replies as scripted, keeps what it received, and fails loudly on an unscripted call. */
export class FakeAgentRuntime implements AgentRuntime {
  /** What each call received, without its signal. */
  readonly calls: Array<Omit<AgentRuntimeInput, "signal">> = [];
  /** When each endless generation saw its signal aborted, in `performance.now()` milliseconds. */
  readonly abortedAt: number[] = [];
  private readonly steps: Step[] = [];
  private readonly started: Array<() => void> = [];

  willReply(text: string, usage: Partial<AgentReply["usage"]> = {}): this {
    this.steps.push({
      kind: "reply",
      reply: {
        text,
        usage: {
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          totalTokens: 0,
          costUsd: 0,
          ...usage,
        },
      },
    });
    return this;
  }

  /** As the provider refusing the request (`retryable: false`, 401…) or failing for now (5xx). */
  willFail(status: number, retryable: boolean): this {
    this.steps.push({ kind: "fail", error: new AgentRuntimeError(`fake failure ${status}`, { retryable, status }) });
    return this;
  }

  /** A generation that never ends on its own. */
  willGenerateUntilAborted(): this {
    this.steps.push({ kind: "endless" });
    return this;
  }

  /** Resolves when the `count`-th call has started. */
  callStarted(count: number): Promise<void> {
    if (this.calls.length >= count) return Promise.resolve();
    return new Promise((resolve) => this.started.push(() => this.calls.length >= count && resolve()));
  }

  async reply(input: AgentRuntimeInput): Promise<AgentReply> {
    const { signal, ...received } = input;
    this.calls.push(received);
    for (const notify of this.started) notify();
    const step = this.steps.shift();
    if (!step) throw new Error("FakeAgentRuntime: unscripted call");
    if (step.kind === "reply") return step.reply;
    if (step.kind === "fail") throw step.error;
    await new Promise<void>((resolve) => {
      if (signal.aborted) resolve();
      signal.addEventListener("abort", () => resolve(), { once: true });
    });
    this.abortedAt.push(performance.now());
    throw new AgentRuntimeError("The call to the model was aborted", { retryable: true });
  }
}
