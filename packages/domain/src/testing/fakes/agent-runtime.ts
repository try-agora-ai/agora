import {
  type AgentReply,
  type AgentRuntime,
  AgentRuntimeError,
  type AgentRuntimeInput,
  type AgentUsage,
} from "../../ports/agent-runtime.ts";

type Step =
  /** `calls` calls to the model, each told to `afterModelCall`, then `text`; stopped when it answers no. */
  | { kind: "reply"; calls: number; usage: AgentUsage; text: string }
  | { kind: "fail"; error: AgentRuntimeError }
  /** Generates until its signal is aborted, then fails as the real runtime does after an abort. */
  | { kind: "endless"; calls: number; usage: AgentUsage }
  /** Replies once `gate` resolves; an abort before that fails it as an endless one. */
  | { kind: "gated"; gate: Promise<void>; usage: AgentUsage; text: string };

const usageOf = (usage: Partial<AgentUsage>): AgentUsage => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  totalTokens: 0,
  costUsd: 0,
  ...usage,
});

const times = (usage: AgentUsage, count: number): AgentUsage => ({
  inputTokens: usage.inputTokens * count,
  outputTokens: usage.outputTokens * count,
  cacheReadTokens: usage.cacheReadTokens * count,
  cacheWriteTokens: usage.cacheWriteTokens * count,
  totalTokens: usage.totalTokens * count,
  costUsd: usage.costUsd * count,
});

/** The model's loop faked: replies as scripted, keeps what it received, and fails loudly on an unscripted call. */
export class FakeAgentRuntime implements AgentRuntime {
  /** What each reply received, without its signal and its callback. */
  readonly calls: Array<Omit<AgentRuntimeInput, "signal" | "afterModelCall">> = [];
  /** How many calls to the model every reply made in all, as `afterModelCall` was told (#20). */
  modelCalls = 0;
  /** When each endless generation saw its signal aborted, in `performance.now()` milliseconds. */
  readonly abortedAt: number[] = [];
  private readonly steps: Step[] = [];
  private readonly started: Array<() => void> = [];
  private readonly modelCalled: Array<() => void> = [];

  /** A reply of one call to the model, with its usage. */
  willReply(text: string, usage: Partial<AgentUsage> = {}): this {
    this.steps.push({ kind: "reply", calls: 1, usage: usageOf(usage), text });
    return this;
  }

  /** A reply that takes `calls` calls to the model, each with `usage`: the agent's steps (#20). */
  willWork(calls: number, text: string, usage: Partial<AgentUsage> = {}): this {
    this.steps.push({ kind: "reply", calls, usage: usageOf(usage), text });
    return this;
  }

  /** A generation that ends with `text` only when `gate` resolves. */
  willReplyAfter(gate: Promise<void>, text: string): this {
    this.steps.push({ kind: "gated", gate, usage: usageOf({}), text });
    return this;
  }

  /** As the provider refusing the request (`retryable: false`, 401…) or failing for now (5xx). */
  willFail(status: number, retryable: boolean): this {
    this.steps.push({ kind: "fail", error: new AgentRuntimeError(`fake failure ${status}`, { retryable, status }) });
    return this;
  }

  /** A generation that never ends on its own; with `calls`, after that many calls to the model, each with `usage`. */
  willGenerateUntilAborted(calls = 0, usage: Partial<AgentUsage> = {}): this {
    this.steps.push({ kind: "endless", calls, usage: usageOf(usage) });
    return this;
  }

  /** Resolves when the `count`-th reply has started. */
  callStarted(count: number): Promise<void> {
    if (this.calls.length >= count) return Promise.resolve();
    return new Promise((resolve) => this.started.push(() => this.calls.length >= count && resolve()));
  }

  /** Resolves when `count` calls to the model have ended, in all replies. */
  modelCallsEnded(count: number): Promise<void> {
    if (this.modelCalls >= count) return Promise.resolve();
    return new Promise((resolve) => this.modelCalled.push(() => this.modelCalls >= count && resolve()));
  }

  async reply(input: AgentRuntimeInput): Promise<AgentReply> {
    const { signal, afterModelCall, ...received } = input;
    this.calls.push(received);
    for (const notify of this.started) notify();
    const step = this.steps.shift();
    if (!step) throw new Error("FakeAgentRuntime: unscripted call");
    if (step.kind === "fail") throw step.error;
    // As pi does: the callback hears each call as it ends, and a no stops the loop before the next one.
    const callModel = (count: number, usage: AgentUsage): number => {
      for (let made = 1; made <= count; made++) {
        this.modelCalls++;
        for (const notify of this.modelCalled) notify();
        if (!afterModelCall(usage) && made < count) return made;
      }
      return count;
    };
    if (step.kind === "reply") {
      const made = callModel(step.calls, step.usage);
      const usage = times(step.usage, made);
      return made < step.calls ? { kind: "stopped", usage } : { kind: "finished", text: step.text, usage };
    }
    if (step.kind === "endless") callModel(step.calls, step.usage);
    const aborted = new Promise<"aborted">((resolve) => {
      if (signal.aborted) resolve("aborted");
      signal.addEventListener("abort", () => resolve("aborted"), { once: true });
    });
    const outcome = await Promise.race([
      aborted,
      step.kind === "gated" ? step.gate : new Promise<never>(() => undefined),
    ]);
    if (outcome !== "aborted" && step.kind === "gated") {
      callModel(1, step.usage);
      return { kind: "finished", text: step.text, usage: step.usage };
    }
    this.abortedAt.push(performance.now());
    throw new AgentRuntimeError("The call to the model was aborted", { retryable: true });
  }
}
