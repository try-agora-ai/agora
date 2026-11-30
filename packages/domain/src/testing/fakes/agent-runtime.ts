import {
  type AgentReply,
  type AgentRuntime,
  AgentRuntimeError,
  type AgentRuntimeFailureReason,
  type AgentRuntimeInput,
  type AgentTool,
  type AgentToolOutput,
  type AgentTranscript,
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
  | { kind: "streaming"; forMs: number; everyMs: number; usage: AgentUsage; text: string }
  /**
   * #250: as a model that uses a tool: one call asks `tool` with `args`, the tool runs, and the next call writes the
   * text `write` makes of what each tool gave back. Each element of `calls` is one call asking for a tool.
   */
  | {
      kind: "tools";
      calls: ToolCall[];
      usage: AgentUsage;
      write: (outputs: string[]) => string;
    }
  /**
   * #386: as a model that calls a write: one call asks `tool` with `args`; when its execute answers that it needs an
   * approval, the reply pauses there, else the next call writes what `write` makes of what it gave back.
   */
  | {
      kind: "approval";
      tool: string;
      args: Record<string, unknown>;
      usage: AgentUsage;
      write: (output: string) => string;
      before?: (() => Promise<void>) | undefined;
      after?: (() => Promise<void>) | undefined;
      /** #1403: the deferred tools the reply loaded before the pause, kept in its transcript. */
      loaded?: string[] | undefined;
      /** #1404: calls the reply makes before the write, one call to the model each, as a search that loads it. */
      first?: ToolCall[] | undefined;
    }
  /** #386: a paused reply that goes on: one call writes what `write` makes of the paused call's result. */
  | {
      kind: "resume";
      usage: AgentUsage;
      write: (result: string) => string;
    }
  /**
   * ADR-0122: as pi with steering: one call, then, once `gate` resolves, the safe point after it, where the runtime
   * asks for steers; with any, one more call writes what `write` makes of them, else the first call's text stands.
   */
  | { kind: "steerable"; gate: Promise<void>; usage: AgentUsage; write: (steers: string[]) => string }
  /**
   * #1121: as pi when a steer made a call that wrote the reply go on and the next call is refused by a limit: the reply
   * stops, and the runtime tells the run the size of the text it will not post.
   */
  | { kind: "droppedSteered"; characters: number; usage: AgentUsage };

/**
 * A call to a tool; `before` runs first, as whatever happens in the world while the model thinks, and `after` once the
 * tool answered, as whatever happens while the model writes on what it got.
 */
type ToolCall = {
  tool: string;
  args: Record<string, string>;
  before?: () => Promise<void>;
  after?: () => Promise<void>;
};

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
  /** What each reply received, without its signal, its callbacks and its tools. */
  readonly calls: Array<
    Omit<
      AgentRuntimeInput,
      | "signal"
      | "afterModelCall"
      | "mayCallModelAgain"
      | "onProgress"
      | "onModelTiming"
      | "takeSteering"
      | "tools"
      | "onToolsLoaded"
    >
  > = [];
  /** #250: the names of the tools each reply was offered. */
  readonly toolsOffered: string[][] = [];
  /**
   * #1404: the names of the tools each reply declared to the model from its first call, as the pi adapter does: every
   * tool but the deferred ones, and those a paused reply had loaded.
   */
  readonly toolsDeclared: string[][] = [];
  /** #1404: the deferred tools each reply loaded, in order, as a result's `load` named them. */
  readonly toolsLoaded: string[][] = [];
  /** #626: how each reply was offered each tool: what the model reads of it, and whether a call pauses the reply. */
  readonly toolsDescribed: Array<Array<{ name: string; description: string; write: boolean }>> = [];
  /** #386: what each resumed reply was given as the result of the call it paused on, in order. */
  readonly resumedWith: string[] = [];
  /** #1403: the transcript each resumed reply went on from, in order, as it came through the run's workflow. */
  readonly resumedFrom: AgentTranscript[] = [];
  /** ADR-0122: what each safe point of a steerable reply was given, in order, as the next call would read it. */
  readonly steersRead: string[][] = [];
  /** How many calls to the model every reply made in all, as `afterModelCall` was told (#20). */
  modelCalls = 0;
  /** When each endless generation saw its signal aborted, in `performance.now()` milliseconds. */
  readonly abortedAt: number[] = [];
  private readonly steps: Step[] = [];
  private readonly started: Array<() => void> = [];
  private readonly modelCalled: Array<() => void> = [];
  private readonly written = Promise.withResolvers<void>();

  private seesImages = false;

  private tellsRequests = false;

  /**
   * #1321: from now on each request to the provider is told to `onModelTiming` as it starts, as pi does. Off by default:
   * the Room shows it as a step, which the tests of other steps do not expect.
   */
  willTellRequests(): this {
    this.tellsRequests = true;
    return this;
  }

  private tellRequest(onModelTiming: AgentRuntimeInput["onModelTiming"]): void {
    if (this.tellsRequests) onModelTiming?.("request");
  }

  /** #709 (c2b): the model sees images from now on; it does not until then. */
  willSeeImages(): this {
    this.seesImages = true;
    return this;
  }

  readsImages(): boolean {
    return this.seesImages;
  }

  private windows: Record<string, number> = {};

  /** #984: the window of each model by id, as the provider's catalog lists it; none is known until then. */
  withWindows(windows: Record<string, number>): this {
    this.windows = windows;
    return this;
  }

  contextWindow(model: string): number | undefined {
    return this.windows[model];
  }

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

  /**
   * #250: a reply that calls `tool` once with `args`, then writes what `write` makes of the tool's output: one call to
   * the model asks for the tool, and one more writes the reply.
   */
  willCallTool(tool: string, args: Record<string, string>, write: (output: string) => string): this {
    return this.willCallTools([{ tool, args }], ([output]) => write(output ?? ""));
  }

  /** #250: a reply that calls each tool in `calls` in turn, one call to the model each, then writes. */
  willCallTools(calls: ToolCall[], write: (outputs: string[]) => string, usage: Partial<AgentUsage> = {}): this {
    this.steps.push({ kind: "tools", calls, usage: usageOf(usage), write });
    return this;
  }

  /**
   * #386: a reply whose one call asks for the write `tool` with `args`, and pauses there once its execute answers
   * `needs_approval`; `otherwise` writes the reply from what the call gave back when it did not. `before` runs first,
   * as whatever happens while the model thinks, and `after` once the call answered, before the reply pauses.
   */
  willAskApproval(
    tool: string,
    args: Record<string, unknown>,
    options: {
      otherwise?: (output: string) => string;
      before?: () => Promise<void>;
      after?: () => Promise<void>;
      loaded?: string[];
      first?: ToolCall[];
    } = {},
  ): this {
    this.steps.push({
      kind: "approval",
      tool,
      args,
      usage: usageOf({}),
      write: options.otherwise ?? ((output) => `No approval asked: ${output}`),
      before: options.before,
      after: options.after,
      loaded: options.loaded,
      first: options.first,
    });
    return this;
  }

  /** #386: the paused reply goes on, and `write` makes its text of what the paused call gave back. */
  willResume(write: (result: string) => string, usage: Partial<AgentUsage> = {}): this {
    this.steps.push({ kind: "resume", usage: usageOf(usage), write });
    return this;
  }

  /**
   * ADR-0122: a reply whose first call ends, then waits for `gate` before its safe point, where it reads the steers the
   * Room sent meanwhile; `write` makes the text of the call after them, or of the first call when there were none.
   */
  willReadSteersAfter(gate: Promise<void>, write: (steers: string[]) => string): this {
    this.steps.push({ kind: "steerable", gate, usage: usageOf({}), write });
    return this;
  }

  /** #1121: a steered call writes `characters` of reply, the next one passes a limit, and that text is not posted. */
  willDropSteeredText(characters: number): this {
    this.steps.push({ kind: "droppedSteered", characters, usage: usageOf({}) });
    return this;
  }

  /** A generation that ends with `text`, of one call to the model with `usage`, only when `gate` resolves. */
  willReplyAfter(gate: Promise<void>, text: string, usage: Partial<AgentUsage> = {}): this {
    this.steps.push({ kind: "gated", gate, usage: usageOf(usage), text });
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

  /** As pi failing before any call to the provider, with the closed reason it names (#1068): a credential, its auth. */
  willFailBeforeAnswer(reason: AgentRuntimeFailureReason): this {
    this.steps.push({ kind: "fail", error: new AgentRuntimeError("fake failure", { retryable: false, reason }) });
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
    const {
      signal,
      afterModelCall,
      mayCallModelAgain,
      onProgress,
      onModelTiming,
      takeSteering,
      onUnpostedText,
      onToolsLoaded,
      tools = [],
      resume,
      ...received
    } = input;
    this.calls.push(received);
    this.toolsOffered.push(tools.map((tool) => tool.name));
    this.toolsDescribed.push(
      tools.map((tool) => ({ name: tool.name, description: tool.description, write: "write" in tool })),
    );
    // #1404: as the pi adapter, a deferred tool is declared once a result loads it; a paused reply had some loaded.
    const loaded = new Set(
      (resume?.transcript.loaded ?? []).filter((name) => tools.some((tool) => tool.name === name)),
    );
    const loadedNow: string[] = [];
    this.toolsDeclared.push(tools.filter((tool) => !tool.deferred || loaded.has(tool.name)).map((tool) => tool.name));
    this.toolsLoaded.push(loadedNow);
    const heard = (output: AgentToolOutput) => {
      for (const name of output.load ?? []) {
        if (loaded.has(name) || !tools.some((tool) => tool.name === name && tool.deferred)) continue;
        loaded.add(name);
        loadedNow.push(name);
      }
      return output;
    };
    // As pi does: a deferred tool not loaded yet is unknown, unless the runtime answers its call by name (`whenUndeclared`).
    const callTool = async (tool: AgentTool, args: Record<string, unknown>): Promise<AgentToolOutput> => {
      if (tool.deferred && !loaded.has(tool.name)) {
        if (tool.whenUndeclared === undefined) return { content: `Tool ${tool.name} not found`, resultCount: 0 };
        return heard(await tool.whenUndeclared());
      }
      return heard(
        "inputSchema" in tool
          ? await tool.execute(args, signal)
          : await tool.execute(Object.fromEntries(Object.entries(args).map(([k, v]) => [k, String(v)])), signal),
      );
    };
    for (const notify of this.started) notify();
    const step = this.steps.shift();
    if (!step) throw new Error("FakeAgentRuntime: unscripted call");
    if (step.kind === "fail") throw step.error;
    if ((step.kind === "resume") !== (resume !== undefined)) {
      throw new Error(`FakeAgentRuntime: a ${step.kind} step got ${resume ? "a resume" : "no resume"}`);
    }
    // As pi does: the callback hears each call as it ends, and a no stops the loop before the next one.
    const callModel = (count: number, usage: AgentUsage): number => {
      for (let made = 1; made <= count; made++) {
        this.tellRequest(onModelTiming);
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
    if (step.kind === "tools") {
      // As the pi adapter: the call asking for a tool is heard before the tool runs, and a no keeps it from running;
      // after it ran, a no to calling again stops before the next call.
      const outputs: string[] = [];
      for (const [index, call] of step.calls.entries()) {
        const tool = tools.find((offered) => offered.name === call.tool);
        if (!tool) throw new Error(`FakeAgentRuntime: the tool ${call.tool} was not offered`);
        await call.before?.();
        this.tellRequest(onModelTiming);
        this.modelCalls++;
        for (const notify of this.modelCalled) notify();
        if (!afterModelCall(step.usage)) return { kind: "stopped", usage: times(step.usage, index + 1) };
        outputs.push((await callTool(tool, call.args)).content);
        await call.after?.();
        if (!mayCallModelAgain()) return { kind: "stopped", usage: times(step.usage, index + 1) };
      }
      callModel(1, step.usage);
      return { kind: "finished", text: step.write(outputs), usage: times(step.usage, step.calls.length + 1) };
    }
    if (step.kind === "approval") {
      for (const call of step.first ?? []) {
        const first = tools.find((offered) => offered.name === call.tool);
        if (!first) throw new Error(`FakeAgentRuntime: the tool ${call.tool} was not offered`);
        this.tellRequest(onModelTiming);
        this.modelCalls++;
        for (const notify of this.modelCalled) notify();
        if (!afterModelCall(step.usage)) return { kind: "stopped", usage: step.usage };
        await callTool(first, call.args);
      }
      const tool = tools.find((offered) => offered.name === step.tool);
      if (!tool) throw new Error(`FakeAgentRuntime: the tool ${step.tool} was not offered`);
      await step.before?.();
      this.tellRequest(onModelTiming);
      this.modelCalls++;
      for (const notify of this.modelCalled) notify();
      if (!afterModelCall(step.usage)) return { kind: "stopped", usage: step.usage };
      const output = await callTool(tool, step.args);
      await step.after?.();
      if (output.outcome === "needs_approval") {
        const kept = step.loaded ?? (loaded.size > 0 ? [...loaded] : undefined);
        const transcript = {
          messages: [{ asked: step.tool, args: step.args, answered: output.content }],
          pausedCallId: `call_${this.calls.length}`,
          ...(kept !== undefined && { loaded: kept }),
        };
        if (step.loaded !== undefined) onToolsLoaded?.(step.loaded.length);
        else if (loadedNow.length > 0) onToolsLoaded?.(loadedNow.length);
        return { kind: "paused", usage: step.usage, transcript };
      }
      if (!mayCallModelAgain()) return { kind: "stopped", usage: step.usage };
      callModel(1, step.usage);
      return { kind: "finished", text: step.write(output.content), usage: times(step.usage, 2) };
    }
    if (step.kind === "steerable") {
      callModel(1, step.usage);
      await step.gate;
      const steers = (await takeSteering?.()) ?? [];
      this.steersRead.push(steers);
      if (steers.length === 0) return { kind: "finished", text: step.write([]), usage: step.usage };
      callModel(1, step.usage);
      return { kind: "finished", text: step.write(steers), usage: times(step.usage, 2) };
    }
    if (step.kind === "droppedSteered") {
      const made = callModel(2, step.usage);
      if (made === 2) throw new Error("FakeAgentRuntime: a dropped steered text needs a limit after the first call");
      onUnpostedText?.(step.characters);
      return { kind: "stopped", usage: times(step.usage, made) };
    }
    if (step.kind === "resume" && resume !== undefined) {
      this.resumedWith.push(resume.result);
      this.resumedFrom.push(resume.transcript);
      callModel(1, step.usage);
      return { kind: "finished", text: step.write(resume.result), usage: step.usage };
    }
    if (step.kind === "endless") callModel(step.calls, step.usage);
    // #1321: the request that never ends is in flight until the abort.
    if (step.kind === "endless" || step.kind === "gated" || step.kind === "streaming") this.tellRequest(onModelTiming);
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
