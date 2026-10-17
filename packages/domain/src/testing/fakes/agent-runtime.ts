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
  /**
   * Generates until its signal is aborted, then ends as the real runtime does after an abort (#37): the call told to
   * `afterModelCall` with zero usage, and the text written so far. `partial` is written a piece at a time, each piece
   * a sign of life of the stream; without it the stream is silent, as one that hangs.
   */
  | { kind: "endless"; calls: number; usage: AgentUsage; partial: string }
  /** Replies once `gate` resolves; an abort before that ends it as an endless one, with no text. */
  | { kind: "gated"; gate: Promise<void>; usage: AgentUsage; text: string }
  /** Streams for `forMs`, a sign of life every `everyMs`, then replies; an abort before that ends it with no text. */
  | { kind: "streaming"; forMs: number; everyMs: number; usage: AgentUsage; text: string };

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
  readonly calls: Array<Omit<AgentRuntimeInput, "signal" | "afterModelCall" | "onProgress">> = [];
  /** How many calls to the model every reply made in all, as `afterModelCall` was told (#20). */
  modelCalls = 0;
  /** When each endless generation saw its signal aborted, in `performance.now()` milliseconds. */
  readonly abortedAt: number[] = [];
  private readonly steps: Step[] = [];
  private readonly started: Array<() => void> = [];
  private readonly modelCalled: Array<() => void> = [];
  private readonly written = Promise.withResolvers<void>();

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

  /** A long generation whose stream keeps sending: a sign of life every `everyMs`, and `text` after `forMs` (#37). */
  willStreamFor(forMs: number, everyMs: number, text: string): this {
    this.steps.push({ kind: "streaming", forMs, everyMs, usage: usageOf({}), text });
    return this;
  }

  /** As the provider refusing the request (`retryable: false`, 401…) or failing for now (5xx). */
  willFail(status: number, retryable: boolean): this {
    this.steps.push({ kind: "fail", error: new AgentRuntimeError(`fake failure ${status}`, { retryable, status }) });
    return this;
  }

  /**
   * A generation that never ends on its own and whose stream says nothing, as one that hangs; with `calls`, after
   * that many calls to the model, each with `usage`.
   */
  willGenerateUntilAborted(calls = 0, usage: Partial<AgentUsage> = {}): this {
    this.steps.push({ kind: "endless", calls, usage: usageOf(usage), partial: "" });
    return this;
  }

  /**
   * A slow generation that never ends on its own: it writes `partial` a piece at a time, every few milliseconds, and
   * an abort ends it with what it wrote (#37).
   */
  willWriteUntilAborted(partial: string): this {
    this.steps.push({ kind: "endless", calls: 0, usage: usageOf({}), partial });
    return this;
  }

  /** Resolves when an endless generation has written the whole of its `partial`. */
  partialWritten(): Promise<void> {
    return this.written.promise;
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
    const { signal, afterModelCall, onProgress, ...received } = input;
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
    if (step.kind === "streaming") {
      const beats = setInterval(onProgress, step.everyMs);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const done = new Promise<"done">((resolve) => {
          timer = setTimeout(resolve, step.forMs, "done");
        });
        if ((await Promise.race([aborted, done])) === "done") {
          callModel(1, step.usage);
          return { kind: "finished", text: step.text, usage: step.usage };
        }
      } finally {
        clearInterval(beats);
        clearTimeout(timer);
      }
    }
    let text = "";
    const pieces = step.kind === "endless" ? (step.partial.match(/.{1,4}/gsu) ?? []) : [];
    const writing = setInterval(() => {
      const piece = pieces.shift();
      if (piece === undefined) return this.written.resolve();
      text += piece;
      onProgress();
    }, 5);
    try {
      const outcome = await Promise.race([
        aborted,
        step.kind === "gated" ? step.gate : new Promise<never>(() => undefined),
      ]);
      if (outcome !== "aborted" && step.kind === "gated") {
        callModel(1, step.usage);
        return { kind: "finished", text: step.text, usage: step.usage };
      }
    } finally {
      clearInterval(writing);
    }
    this.abortedAt.push(performance.now());
    // As the real model: the call cut short reports zero tokens and zero cost, however much it already wrote.
    callModel(1, usageOf({}));
    return { kind: "aborted", text };
  }
}
