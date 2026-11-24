import { afterEach, describe, expect, it } from "vitest";
import { AgentRuntimeError } from "../../ports/agent-runtime.ts";
import { FakeOpenAiResponses } from "../../testing/fakes/openai-responses.ts";
import { createPiAgentRuntime } from "./pi-agent-runtime.ts";

// The real adapter and the real provider SDK, with OpenAI faked at the network edge (#18, "Contrato").

let fake: FakeOpenAiResponses;

async function startRuntime() {
  fake = new FakeOpenAiResponses();
  const baseUrl = await fake.start();
  return createPiAgentRuntime({ apiKey: "test-key", baseUrl });
}

afterEach(async () => {
  await fake?.stop();
});

const input = (overrides: { model?: string; signal?: AbortSignal } = {}) => ({
  systemPrompt: "You are Atlas.",
  messages: ["[Maya]: what did we agree on?", "[Atlas]: to ship on Friday.", "[Maya]: sum it up"],
  model: overrides.model ?? "gpt-4.1",
  signal: overrides.signal ?? new AbortController().signal,
  afterModelCall: () => true,
  mayCallModelAgain: () => true,
  onProgress: () => undefined,
});

const textsOf = (body: unknown): string[] => JSON.stringify(body).match(/\[(Maya|Atlas)\]: [^"]*/g) ?? [];

describe("the pi agent runtime", () => {
  // fails if: per-run context is sent before the conversation, invalidating its reusable prefix
  it("sends fixed instructions and the snapshot, then the conversation, then the per-run suffix", async () => {
    const runtime = await startRuntime();
    fake.willAnswer({ kind: "reply", text: "Ok.", usage: { input: 1, output: 1 } });
    const given = { ...input(), systemPrompt: "A fixed\n\nB snapshot", contextSuffix: "D today and board" };

    await runtime.reply(given);

    const body = JSON.stringify(fake.requests[0]?.body);
    expect(body.indexOf("A fixed")).toBeLessThan(body.indexOf("B snapshot"));
    expect(body.indexOf("B snapshot")).toBeLessThan(body.indexOf("[Maya]: what"));
    expect(body.indexOf("D today and board")).toBeGreaterThan(body.indexOf("[Maya]: sum it up"));
  });

  // fails if: a steer read at the safe point after a call does not reach the next call to the model, or the reply the
  // call wrote before it is dropped for the next call's text (ADR-0122, #1121)
  it("a steer read after a call goes to the model as a person's message, and the reply keeps what that call wrote", async () => {
    const runtime = await startRuntime();
    fake.willAnswer(
      { kind: "reply", text: "We ship Friday.", usage: { input: 1, output: 1 } },
      { kind: "reply", text: "The Safari bug is fixed too.", usage: { input: 1, output: 1 } },
    );
    const steers = [["[Bea]: also the Safari bug"]];

    const reply = await runtime.reply({ ...input(), takeSteering: async () => steers.shift() ?? [] });

    expect(reply).toEqual(
      expect.objectContaining({ kind: "finished", text: "We ship Friday.\n\nThe Safari bug is fixed too." }),
    );
    expect(fake.requests).toHaveLength(2);
    expect(JSON.stringify(fake.requests[0]?.body)).not.toContain("[Bea]: also the Safari bug");
    const second = JSON.stringify(fake.requests[1]?.body);
    expect(second).toContain("[Bea]: also the Safari bug");
    expect(second).toContain("Your reply above will be posted as you wrote it");
  });

  // fails if: what a steered call wrote is lost without a word when the reply ends with nothing to post, or the
  // runtime tells the run the text instead of its size (#1121)
  it("a reply that stops at its limit after a steer tells the run the size of the text it will not post", async () => {
    const runtime = await startRuntime();
    fake.willAnswer(
      { kind: "reply", text: "We ship Friday.", usage: { input: 1, output: 1 } },
      { kind: "tool_call", name: "search_library", args: { query: "Safari" }, usage: { input: 1, output: 1 } },
    );
    const steers = [["[Bea]: also the Safari bug"]];
    let calls = 0;
    const unposted: unknown[][] = [];

    const reply = await runtime.reply({
      ...input(),
      afterModelCall: () => ++calls < 2,
      takeSteering: async () => steers.shift() ?? [],
      onUnpostedText: (...args: unknown[]) => unposted.push(args),
      tools: [
        {
          name: "search_library",
          description: "Searches the Room's documents.",
          parameters: { query: { description: "What to look for." } },
          execute: async () => ({ content: "Nothing was found.", resultCount: 0 }),
        },
      ],
    });

    expect(reply.kind).toBe("stopped");
    expect(unposted).toEqual([[15]]);
  });

  // fails if: a steer is read, and so marked read, after a call that reached the run's limit, which makes no next call
  it("no steer is asked for after a call the run's limit stops", async () => {
    const runtime = await startRuntime();
    fake.willAnswer({ kind: "reply", text: "We ship Friday.", usage: { input: 1, output: 1 } });
    let asked = 0;

    await runtime.reply({
      ...input(),
      afterModelCall: () => false,
      takeSteering: async () => {
        asked++;
        return ["[Bea]: also the Safari bug"];
      },
    });

    expect(asked).toBe(0);
    expect(fake.requests).toHaveLength(1);
  });

  // fails if: stream headers or empty blocks count as a token, or timing observers receive any provider content
  it.each([
    { text: "zzcanary-token", expected: [["request"], ["token"], ["end"]] },
    { text: "", expected: [["request"], ["end"]] },
  ])(
    "reports request, token deltas and completion as content-free timing signals for '$text'",
    async ({ text, expected }) => {
      const runtime = await startRuntime();
      fake.willAnswer({ kind: "reply", text, usage: { input: 1, output: 1 } });
      const signals: unknown[][] = [];
      const given = { ...input(), onModelTiming: (...args: unknown[]) => signals.push(args) };
      await runtime.reply(given);
      expect(signals).toEqual(expected);
    },
  );

  // fails if: a ceiling of output tokens does not reach the provider, or stays on a reply that gave none (#761)
  it("a ceiling of output tokens goes to the provider; without one, the model's own limit does", async () => {
    const runtime = await startRuntime();
    fake.willAnswer(
      { kind: "reply", text: "Short.", usage: { input: 1, output: 1 } },
      { kind: "reply", text: "Short.", usage: { input: 1, output: 1 } },
    );

    await runtime.reply({ ...input(), maxOutputTokens: 1234 });
    await runtime.reply(input());

    expect(Object(fake.requests[0]?.body).max_output_tokens).toBe(1234);
    // pi's limit for the model, as before any ceiling.
    expect(Object(fake.requests[1]?.body).max_output_tokens).toBe(32768);
  });

  // fails if: the adapter does not return the final text, or reads the usage or the cost from the wrong fields
  it("returns the reply's text and its usage, with the cost from the model's prices", async () => {
    const runtime = await startRuntime();
    fake.willAnswer({ kind: "reply", text: "We ship on Friday.", usage: { input: 1000, output: 500, cached: 200 } });

    const reply = await runtime.reply(input());

    expect(reply).toEqual({
      kind: "finished",
      text: "We ship on Friday.",
      usage: {
        inputTokens: 1000,
        outputTokens: 500,
        // #1302: OpenAI reports the reasoning part of the output, here none.
        reasoningTokens: 0,
        cacheReadTokens: 200,
        cacheWriteTokens: 0,
        totalTokens: 1700,
        costUsd: 0.0061,
        // #1313: priced by our table, by Agora's key.
        billingPath: "api",
        priceVersion: "2026-11-24",
      },
    });
  });

  // fails if: a call is priced by pi's table rather than ours, a stand-in by the model it runs as, or the usage does not
  // say which table and which path priced it (#1313)
  it("prices each call by our own table, with the table's version and the path the call took", async () => {
    const runtime = await startRuntime();
    fake.willAnswer({ kind: "reply", text: "Ok.", usage: { input: 1000, output: 500, cached: 200 } });

    const reply = await runtime.reply(input({ model: "gpt-6.1-terra" }));

    // GPT-6.1 Terra, which runs as GPT-6.1 Sol: 1000 × 1 + 200 × 0.05 + 500 × 5 per million, not Sol's 0.00702.
    expect(reply).toMatchObject({ usage: { costUsd: 0.00351, billingPath: "api", priceVersion: "2026-11-24" } });
  });

  // fails if: a model our table does not price reaches the provider, and its calls go unpriced (#1313)
  it("a model without a price is unavailable, before any call", async () => {
    const runtime = await startRuntime();

    const failure = await runtime.reply(input({ model: "gpt-4" })).catch((error: unknown) => error);

    expect(failure).toMatchObject({ retryable: false, unavailable: true });
    expect(fake.requests).toHaveLength(0);
  });

  // fails if: a service starts with a model it will call and cannot price (#1313)
  it("refuses to start when a model it is told it will call has no price", () => {
    expect(() => createPiAgentRuntime({ apiKey: "test-key", models: ["gpt-6-luna", "gpt-4"] })).toThrow(
      "No price in model-prices.ts for: gpt-4",
    );
  });

  // fails if: the run is not told each call to the model and its cost as it ends, so its limits are never checked
  // (#20, item 2)
  it("tells afterModelCall the usage of each call to the model, a failed one included", async () => {
    const runtime = await startRuntime();
    fake.willAnswer(
      { kind: "reply", text: "We ship on Friday.", usage: { input: 1000, output: 500, cached: 200 } },
      { kind: "status", status: 503 },
    );
    const heard: Array<{ totalTokens: number; costUsd: number }> = [];
    const afterModelCall = (usage: { totalTokens: number; costUsd: number }) => {
      heard.push({ totalTokens: usage.totalTokens, costUsd: usage.costUsd });
      return true;
    };

    await runtime.reply({ ...input(), afterModelCall });
    await runtime.reply({ ...input(), afterModelCall }).catch(() => undefined);

    expect(heard).toEqual([
      { totalTokens: 1700, costUsd: 0.0061 },
      { totalTokens: 0, costUsd: 0 },
    ]);
  });

  // fails if: the instructions, the messages, their order, the model or the key do not reach the provider
  it("sends the instructions, the messages in order, the model and the key", async () => {
    const runtime = await startRuntime();
    fake.willAnswer({ kind: "reply", text: "ok", usage: { input: 1, output: 1 } });

    await runtime.reply(input());

    expect(fake.requests).toHaveLength(1);
    const [request] = fake.requests;
    expect(request?.path).toBe("/v1/responses");
    expect(request?.authorization).toBe("Bearer test-key");
    expect(request?.body).toMatchObject({ model: "gpt-4.1" });
    expect(JSON.stringify(request?.body)).toContain("You are Atlas.");
    expect(textsOf(request?.body)).toEqual([
      "[Maya]: what did we agree on?",
      "[Atlas]: to ship on Friday.",
      "[Maya]: sum it up",
    ]);
  });

  // fails if: a refusal of the provider is retried, or a transient failure is not
  it.each([
    { status: 400, retryable: false },
    { status: 401, retryable: false },
    { status: 404, retryable: false },
    { status: 429, retryable: true },
    { status: 500, retryable: true },
    { status: 503, retryable: true },
  ])(
    "a $status from the provider fails with retryable $retryable, and is not retried inside",
    async ({ status, retryable }) => {
      const runtime = await startRuntime();
      fake.willAnswer({ kind: "status", status });

      const failure = await runtime.reply(input()).catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(AgentRuntimeError);
      expect(failure).toMatchObject({ retryable, status });
      // pi 1.1.0 does not retry by itself: every new try is Temporal's (#18, item 11).
      expect(fake.requests).toHaveLength(1);
    },
  );

  // fails if: the message of the failure carries the provider's body, which may echo the conversation (ADR-0014)
  it("keeps the provider's answer out of the failure's message", async () => {
    const runtime = await startRuntime();
    fake.willAnswer({ kind: "status", status: 401 });

    const failure = await runtime.reply(input()).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(AgentRuntimeError);
    expect(String(failure)).not.toContain("fake status");
  });

  // fails if: aborting the signal does not stop the call to the model, or loses what the model wrote until then
  // (#37, item 2)
  it("aborting the signal stops the call, and the reply ends with the text written so far", async () => {
    const runtime = await startRuntime();
    fake.willAnswer({ kind: "endless", piece: "and " });
    const controller = new AbortController();
    // #274: abort only once a piece of text has arrived, waiting for the event rather than for a time. pi reports,
    // before the first piece, the agent's and the turn's start, the start and end of each of the 3 messages, the
    // reply's start and its empty text part: 10 events, the first 8 before any request. Should pi add one, the abort
    // comes before the text and this fails.
    const firstPiece = Promise.withResolvers<void>();
    let events = 0;
    const heard: Array<{ totalTokens: number; costUsd: number }> = [];

    const reply = runtime.reply({
      ...input({ signal: controller.signal }),
      onProgress: () => {
        events += 1;
        if (events > 10) firstPiece.resolve();
      },
      afterModelCall: (usage) => {
        heard.push({ totalTokens: usage.totalTokens, costUsd: usage.costUsd });
        return true;
      },
    });
    await firstPiece.promise;
    controller.abort();

    const aborted = await reply;
    expect(aborted.kind).toBe("aborted");
    expect(aborted.kind === "aborted" && aborted.text).toMatch(/^(and )+$/);
    await expect.poll(() => fake.closedEarly).toBe(1);
    // The provider's usage of a call cut short: zero, though it sent tokens and charges them (#37, item 3).
    expect(heard).toEqual([{ totalTokens: 0, costUsd: 0 }]);
  });

  // fails if: a model the provider does not offer reaches the network, or is retried
  it("a model the provider does not have fails without retry and without calling it", async () => {
    const runtime = await startRuntime();

    const failure = await runtime.reply(input({ model: "no-such-model" })).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(AgentRuntimeError);
    expect(failure).toMatchObject({ retryable: false });
    expect(fake.requests).toHaveLength(0);
  });

  // fails if: a tool the model asks for does not run with the model's arguments, its output does not go back to the
  // model, or the reply does not go on to the model's text (#250)
  it("runs a tool the model asks for, gives its output back to the model, and replies with the text after it", async () => {
    const runtime = await startRuntime();
    fake.willAnswer(
      { kind: "tool_call", name: "search_library", args: { query: "ship date" }, usage: { input: 100, output: 10 } },
      { kind: "reply", text: "Friday.", usage: { input: 200, output: 5 } },
    );
    const received: Array<Record<string, string>> = [];
    const calls: number[] = [];

    const reply = await runtime.reply({
      ...input(),
      afterModelCall: (usage) => {
        calls.push(usage.totalTokens);
        return true;
      },
      tools: [
        {
          name: "search_library",
          description: "Searches the Room's documents.",
          parameters: { query: { description: "What to look for." } },
          async execute(args: Record<string, string>) {
            received.push(args);
            return { content: '<chunk ref="k3x">We ship on Friday.</chunk>', resultCount: 1 };
          },
        },
      ],
    });

    expect(reply.kind === "finished" && reply.text).toBe("Friday.");
    expect(received).toEqual([{ query: "ship date" }]);
    expect(calls).toEqual([110, 205]);
    const [first, second] = fake.requests;
    expect(first?.body).toMatchObject({
      tools: [
        {
          type: "function",
          name: "search_library",
          description: "Searches the Room's documents.",
          parameters: {
            type: "object",
            properties: { query: { type: "string", description: "What to look for." } },
            required: ["query"],
          },
        },
      ],
    });
    expect(JSON.stringify(second?.body)).toContain("We ship on Friday.");
  });

  // fails if: an operation of a Tool reaches the model without the server's JSON Schema, or its arguments reach the
  // operation as strings rather than as the object the model wrote (#384)
  it("an operation of a Tool goes to the model with its JSON Schema, and runs with the model's object", async () => {
    const runtime = await startRuntime();
    const inputSchema = {
      type: "object",
      properties: { team: { type: "string" }, first: { type: "integer" } },
      required: ["team"],
      additionalProperties: false,
    };
    fake.willAnswer(
      {
        kind: "tool_call",
        name: "linear__list_issues",
        args: { team: "ENG", first: 5 },
        usage: { input: 100, output: 10 },
      },
      { kind: "reply", text: "Two are open.", usage: { input: 200, output: 5 } },
    );
    const received: Array<Record<string, unknown>> = [];

    const reply = await runtime.reply({
      ...input(),
      tools: [
        {
          name: "linear__list_issues",
          description: "List issues (the operation list_issues of the Tool Linear).",
          inputSchema,
          async execute(args: Record<string, unknown>) {
            received.push(args);
            return { content: "<tool_result>[]</tool_result>", resultCount: 1, outcome: "ok" as const };
          },
        },
      ],
    });

    expect(reply.kind === "finished" && reply.text).toBe("Two are open.");
    expect(received).toEqual([{ team: "ENG", first: 5 }]);
    expect(fake.requests[0]?.body).toMatchObject({
      tools: [{ type: "function", name: "linear__list_issues", parameters: inputSchema }],
    });
  });

  // fails if: a tool that throws ends the reply, or its error message (which may quote what it read) reaches the model
  it("a tool that throws gives the model an error result without its message, and the reply goes on", async () => {
    const runtime = await startRuntime();
    fake.willAnswer(
      { kind: "tool_call", name: "search_library", args: { query: "ship date" }, usage: { input: 100, output: 10 } },
      { kind: "reply", text: "I could not search.", usage: { input: 200, output: 5 } },
    );
    let ran = 0;

    const reply = await runtime.reply({
      ...input(),
      tools: [
        {
          name: "search_library",
          description: "Searches the Room's documents.",
          parameters: { query: { description: "What to look for." } },
          async execute() {
            ran += 1;
            throw new Error("The Core answered 503 internal with a secret");
          },
        },
      ],
    });

    expect(ran).toBe(1);
    expect(reply.kind === "finished" && reply.text).toBe("I could not search.");
    expect(JSON.stringify(fake.requests[1]?.body)).not.toContain("secret");
  });

  // fails if: a run at its limit after a call that asked for a tool makes the next call anyway (ADR-0036)
  it("a no from afterModelCall after a call that used a tool stops the reply before the next call", async () => {
    const runtime = await startRuntime();
    fake.willAnswer({
      kind: "tool_call",
      name: "search_library",
      args: { query: "ship date" },
      usage: { input: 100, output: 10 },
    });

    const reply = await runtime.reply({
      ...input(),
      afterModelCall: () => false,
      tools: [
        {
          name: "search_library",
          description: "Searches the Room's documents.",
          parameters: { query: { description: "What to look for." } },
          execute: async () => ({ content: "Nothing was found.", resultCount: 0 }),
        },
      ],
    });

    expect(reply.kind).toBe("stopped");
    expect(fake.requests).toHaveLength(1);
  });

  // fails if: the tool a call asks for runs before that call is counted, so a run at its limit still searches
  // (ADR-0036; 1st review of #282)
  it("hears the call that asks for a tool before the tool runs, and a no keeps the tool from running", async () => {
    const runtime = await startRuntime();
    fake.willAnswer({
      kind: "tool_call",
      name: "search_library",
      args: { query: "ship date" },
      usage: { input: 100, output: 10 },
    });
    const order: string[] = [];

    const reply = await runtime.reply({
      ...input(),
      afterModelCall: (usage) => {
        order.push(`model ${usage.totalTokens}`);
        return false;
      },
      tools: [
        {
          name: "search_library",
          description: "Searches the Room's documents.",
          parameters: { query: { description: "What to look for." } },
          async execute() {
            order.push("tool");
            return { content: "Nothing was found.", resultCount: 0 };
          },
        },
      ],
    });

    expect(reply.kind).toBe("stopped");
    expect(order).toEqual(["model 110"]);
    expect(fake.requests).toHaveLength(1);
  });

  // fails if: a run the tool's own step took to its limit makes the next call to the model anyway (ADR-0036)
  it("a no from mayCallModelAgain after the tools ran stops the reply before the next call", async () => {
    const runtime = await startRuntime();
    fake.willAnswer(
      {
        kind: "tool_call",
        name: "search_library",
        args: { query: "ship date" },
        usage: { input: 100, output: 10 },
      },
      { kind: "reply", text: "Friday.", usage: { input: 200, output: 5 } },
    );
    const order: string[] = [];

    const reply = await runtime.reply({
      ...input(),
      afterModelCall: () => {
        order.push("model");
        return true;
      },
      mayCallModelAgain: () => {
        order.push("again?");
        return false;
      },
      tools: [
        {
          name: "search_library",
          description: "Searches the Room's documents.",
          parameters: { query: { description: "What to look for." } },
          async execute() {
            order.push("tool");
            return { content: "Nothing was found.", resultCount: 0 };
          },
        },
      ],
    });

    expect(reply.kind).toBe("stopped");
    expect(order).toEqual(["model", "tool", "again?"]);
    expect(fake.requests).toHaveLength(1);
  });

  /** #386: the write `name` of a Tool, whose execute answers that it waits for an approval, keeping what it got. */
  const writeTool = (name: string, received: Array<Record<string, unknown>>) => ({
    name,
    description: "Create an issue (the operation create_issue of the Tool Linear). It needs the approval of a person.",
    inputSchema: {
      type: "object",
      properties: { title: { type: "string" }, description: { type: "string" } },
      required: ["title"],
    },
    write: true as const,
    async execute(args: Record<string, unknown>) {
      received.push(args);
      return { content: "This action waits for an approval.", resultCount: 0, outcome: "needs_approval" as const };
    },
  });

  // fails if: a write the model asks for does not pause the reply before the next call to the model, the transcript
  // does not survive JSON (Temporal's history), or the reply that goes on does not give the model the write's result in
  // place of the pause and the conversation before it, once (P4 of epic #4, the experiment of continue())
  it("a write pauses the reply, and the reply goes on from its transcript with the write's result", async () => {
    const runtime = await startRuntime();
    fake.willAnswer(
      { kind: "tool_call", name: "linear__create_issue", args: { title: "Safari" }, usage: { input: 100, output: 10 } },
      { kind: "reply", text: "Filed ENG-2.", usage: { input: 200, output: 5 } },
    );
    const received: Array<Record<string, unknown>> = [];
    const tools = [writeTool("linear__create_issue", received)];

    const paused = await runtime.reply({ ...input(), tools, contextSuffix: "D current context" });

    expect(paused.kind).toBe("paused");
    expect(fake.requests).toHaveLength(1);
    expect(received).toEqual([{ title: "Safari" }]);
    if (paused.kind !== "paused") return;
    const transcript = JSON.parse(JSON.stringify(paused.transcript));
    const resumed = await runtime.reply({
      ...input(),
      tools,
      contextSuffix: "D current context",
      resume: { transcript, result: "ENG-2 was created." },
    });

    expect(resumed).toMatchObject({ kind: "finished", text: "Filed ENG-2." });
    expect(fake.requests).toHaveLength(2);
    const second = JSON.stringify(fake.requests[1]?.body);
    expect(second).toContain("ENG-2 was created.");
    expect(second.match(/D current context/g)).toHaveLength(1);
    expect(second).not.toContain("This action waits for an approval.");
    expect(second).toContain("linear__create_issue");
    expect(textsOf(fake.requests[1]?.body)).toEqual(textsOf(fake.requests[0]?.body));
  });

  /** #1113: the `tool_choice` of each request the fake got, in order. */
  const toolChoices = () =>
    fake.requests.map(({ body }) =>
      typeof body === "object" && body !== null && "tool_choice" in body ? body.tool_choice : undefined,
    );

  /** #1113: a reply paused on `linear__create_issue` with the title "Safari", as JSON through Temporal's history. */
  async function pausedOnSafari(
    runtime: ReturnType<typeof createPiAgentRuntime>,
    received: Array<Record<string, unknown>>,
  ) {
    const tools = [writeTool("linear__create_issue", received)];
    const paused = await runtime.reply({ ...input(), tools });
    if (paused.kind !== "paused") throw new Error(`expected a pause, got ${paused.kind}`);
    return { tools, transcript: JSON.parse(JSON.stringify(paused.transcript)) };
  }

  /** #1113: the `tool_choice` that names the declined Tool, as the OpenAI Responses API takes it. */
  const NAMED = { type: "function", name: "linear__create_issue" };
  const REASON = "Use the team OPS instead of ENG";
  const SAFARI = {
    kind: "tool_call",
    name: "linear__create_issue",
    args: { title: "Safari" },
    usage: { input: 1, output: 1 },
  } as const;
  const WHY_NOT = {
    blocker: "There is no team OPS in Linear.",
    reply: "I won't file it again: there is no team OPS in Linear.",
  };
  const cannotFollow = (args: Record<string, unknown>) =>
    ({ kind: "tool_call", name: "cannot_follow_reason", args, usage: { input: 1, output: 1 } }) as const;
  /** #1113: the reply paused on Safari goes on after Bea declined it with `REASON`. */
  const declinedSafari = (
    runtime: ReturnType<typeof createPiAgentRuntime>,
    paused: Awaited<ReturnType<typeof pausedOnSafari>>,
    received: Array<Record<string, unknown>>,
    tools = paused.tools,
  ) =>
    runtime.reply({
      ...input(),
      tools,
      resume: {
        transcript: paused.transcript,
        result: "Bea declined this action: it was not done.",
        adapt: { arguments: received[0] ?? {}, reason: REASON },
      },
    });

  // fails if: after a decline with a reason the first call does not name the declined Tool, saying why it cannot is
  // offered before that attempt came back unchanged, or the why-not is not the reply (#1113, ADR-0136)
  it("after a decline with a reason, the first call names the declined Tool, and only after it came back unchanged is why-not the reply", async () => {
    const runtime = await startRuntime();
    fake.willAnswer(SAFARI, SAFARI, cannotFollow(WHY_NOT));
    const received: Array<Record<string, unknown>> = [];
    const paused = await pausedOnSafari(runtime, received);

    const resumed = await declinedSafari(runtime, paused, received);

    expect(resumed).toMatchObject({ kind: "finished", text: WHY_NOT.reply });
    expect(toolChoices()).toEqual([undefined, NAMED, "required"]);
    expect(JSON.stringify(fake.requests[2]?.body)).toContain("Not asked for: this is the declined action, unchanged.");
    expect(received).toEqual([{ title: "Safari" }]);
  });

  // fails if: the declined action asked for again unchanged (as the Tool would get it) reaches the Tool, or the call
  // after the refusal is not required to adapt again (#1113, ADR-0136)
  it("after a decline with a reason, the same action unchanged is refused, and the next call must adapt again", async () => {
    const runtime = await startRuntime();
    // The model's arguments as the paused transcript keeps them; the Tool, and the Room's request, get the title only.
    const literal = { ...SAFARI, args: { title: "Safari", description: null } };
    fake.willAnswer(literal, literal, { ...SAFARI, args: { title: "Safari on iOS" } });
    const received: Array<Record<string, unknown>> = [];
    const paused = await pausedOnSafari(runtime, received);

    const resumed = await declinedSafari(runtime, paused, received);

    expect(resumed.kind).toBe("paused");
    expect(received).toEqual([{ title: "Safari" }, { title: "Safari on iOS" }]);
    expect(toolChoices()).toEqual([undefined, NAMED, "required"]);
    expect(JSON.stringify(fake.requests[2]?.body)).toContain("Not asked for: this is the declined action, unchanged.");
  });

  // fails if: saying why it cannot is accepted while the call names the declined Tool (a provider that ignores
  // `tool_choice`), so the model skips the attempt to adapt (#1113, ADR-0136)
  it("after a decline with a reason, why-not before the attempt with the declined Tool is refused, twice in a row too", async () => {
    const runtime = await startRuntime();
    fake.willAnswer(SAFARI, cannotFollow(WHY_NOT), cannotFollow(WHY_NOT), {
      ...SAFARI,
      args: { title: "Safari on iOS" },
    });
    const received: Array<Record<string, unknown>> = [];
    const paused = await pausedOnSafari(runtime, received);

    const resumed = await declinedSafari(runtime, paused, received);

    expect(resumed.kind).toBe("paused");
    expect(received).toEqual([{ title: "Safari" }, { title: "Safari on iOS" }]);
    // Until the model calls the declined Tool, each forced call names it again.
    expect(toolChoices()).toEqual([undefined, NAMED, NAMED, NAMED]);
    for (const request of [fake.requests[2], fake.requests[3]])
      expect(JSON.stringify(request?.body)).toContain("Not available yet: first call linear__create_issue again");
  });

  // fails if: a why-not that only restates the decline (it cites the decline, or says nothing but the reason's words)
  // is posted as the reply, as GPT-6 Luna did in the staging (#1113, ADR-0136)
  it.each([
    "You declined it and said to use the team OPS.",
    "You rejected it.",
    "The person refused the action.",
    "Você recusou a ação.",
  ])("after a decline with a reason, a why-not that only restates the decline is refused: %s", async (blocker) => {
    const runtime = await startRuntime();
    fake.willAnswer(
      SAFARI,
      SAFARI,
      cannotFollow({ blocker, reply: "OK, I won't ask again." }),
      cannotFollow({ blocker: "The person said: use the team OPS instead of ENG.", reply: "OK, I won't ask again." }),
      { kind: "reply", text: "I could not adapt it.", usage: { input: 1, output: 1 } },
    );
    const received: Array<Record<string, unknown>> = [];
    const paused = await pausedOnSafari(runtime, received);

    const resumed = await declinedSafari(runtime, paused, received);

    // Three calls are forced; the next one goes on as usual, within the run's limits.
    expect(toolChoices()).toEqual([undefined, NAMED, "required", "required", undefined]);
    for (const request of [fake.requests[3], fake.requests[4]])
      expect(JSON.stringify(request?.body)).toContain("other than the decline itself");
    expect(resumed).toMatchObject({ kind: "finished", text: "I could not adapt it." });
    expect(received).toEqual([{ title: "Safari" }]);
  });

  // fails if: with the declined Tool no longer offered, the reply is required to call it, which the provider cannot
  // honour, instead of letting the model say why it cannot (#1113, ADR-0136)
  it("after a decline with a reason, when the declined Tool is not offered, why-not is open from the first call", async () => {
    const runtime = await startRuntime();
    fake.willAnswer(SAFARI, cannotFollow(WHY_NOT));
    const received: Array<Record<string, unknown>> = [];
    const paused = await pausedOnSafari(runtime, received);

    const resumed = await declinedSafari(runtime, paused, received, []);

    expect(resumed).toMatchObject({ kind: "finished", text: WHY_NOT.reply });
    expect(toolChoices()).toEqual([undefined, "required"]);
  });

  // fails if: a call the model makes with its way out of the reason, in the same batch, still reaches a Tool, so the
  // reply pauses on another request and the reason it gave is lost (#1113, ADR-0136)
  it("after a decline with a reason, saying why it cannot follow it ends the batch: no other call of it runs", async () => {
    const runtime = await startRuntime();
    fake.willAnswer(SAFARI, SAFARI, {
      kind: "tool_calls",
      calls: [
        { name: "cannot_follow_reason", args: WHY_NOT },
        { name: "linear__create_issue", args: { title: "Another issue" } },
      ],
      usage: { input: 1, output: 1 },
    });
    const received: Array<Record<string, unknown>> = [];
    const paused = await pausedOnSafari(runtime, received);

    const resumed = await declinedSafari(runtime, paused, received);

    expect(resumed).toMatchObject({ kind: "finished", text: WHY_NOT.reply });
    expect(received).toEqual([{ title: "Safari" }]);
  });

  // fails if: an empty reason for not following the decline counts as adapting, and the Room gets an empty reply
  // (#1113, ADR-0136)
  it("after a decline with a reason, an empty why-not is refused, and the next call must adapt again", async () => {
    const runtime = await startRuntime();
    fake.willAnswer(SAFARI, SAFARI, cannotFollow({ ...WHY_NOT, reply: "   " }), cannotFollow(WHY_NOT));
    const received: Array<Record<string, unknown>> = [];
    const paused = await pausedOnSafari(runtime, received);

    const resumed = await declinedSafari(runtime, paused, received);

    expect(resumed).toMatchObject({ kind: "finished", text: WHY_NOT.reply });
    expect(toolChoices()).toEqual([undefined, NAMED, "required", "required"]);
  });

  // fails if: a reply steered after it wrote the reply, then paused on a write, goes on without that reply, or the
  // runtime tells the run it dropped a text it still posts (#1121)
  it("a steered reply that pauses on a write keeps what it wrote before the steer when it goes on", async () => {
    const runtime = await startRuntime();
    fake.willAnswer(
      { kind: "reply", text: "We ship Friday.", usage: { input: 1, output: 1 } },
      { kind: "tool_call", name: "linear__create_issue", args: { title: "Safari" }, usage: { input: 1, output: 1 } },
      { kind: "reply", text: "Filed ENG-2 for the Safari bug.", usage: { input: 1, output: 1 } },
    );
    const tools = [writeTool("linear__create_issue", [])];
    const steers = [["[Bea]: also file the Safari bug"]];
    const unposted: number[] = [];

    const paused = await runtime.reply({
      ...input(),
      tools,
      takeSteering: async () => steers.shift() ?? [],
      onUnpostedText: (characters) => unposted.push(characters),
    });
    if (paused.kind !== "paused") throw new Error(`expected a pause, got ${paused.kind}`);
    const resumed = await runtime.reply({
      ...input(),
      tools,
      onUnpostedText: (characters) => unposted.push(characters),
      resume: { transcript: JSON.parse(JSON.stringify(paused.transcript)), result: "ENG-2 was created." },
    });

    expect(resumed).toMatchObject({ kind: "finished", text: "We ship Friday.\n\nFiled ENG-2 for the Safari bug." });
    expect(unposted).toEqual([]);
  });

  // fails if: an approval paused before #1028 resumes without the date, board or other per-run context
  it("restores D when resuming a transcript created before prompt bands", async () => {
    const runtime = await startRuntime();
    fake.willAnswer(
      { kind: "tool_call", name: "linear__create_issue", args: { title: "Safari" }, usage: { input: 100, output: 10 } },
      { kind: "reply", text: "Filed.", usage: { input: 100, output: 5 } },
    );
    const tools = [writeTool("linear__create_issue", [])];
    const paused = await runtime.reply({ ...input(), systemPrompt: "A fixed\n\nD legacy system context", tools });
    if (paused.kind !== "paused") throw new Error("Expected a paused reply");
    const transcript = JSON.parse(JSON.stringify(paused.transcript));
    expect(JSON.stringify(transcript)).not.toContain("D legacy system context");

    await runtime.reply({
      ...input(),
      tools,
      contextSuffix: "D restored context",
      resume: { transcript, result: "Approved." },
    });

    const body = JSON.stringify(fake.requests[1]?.body);
    expect(body.match(/D restored context/g)).toHaveLength(1);
    expect(body.indexOf("D restored context")).toBeGreaterThan(body.indexOf("[Maya]: sum it up"));
    expect(body).toContain("Approved.");
  });

  // fails if: two writes in one batch both run their execute, or the second does not tell the model it waits for the
  // first (P4 of epic #4: one action at a time)
  it("a second write in the same batch is refused with one action at a time, and only the first pauses", async () => {
    const runtime = await startRuntime();
    fake.willAnswer(
      {
        kind: "tool_calls",
        calls: [
          { name: "linear__create_issue", args: { title: "Safari" } },
          { name: "linear__create_issue", args: { title: "Firefox" } },
        ],
        usage: { input: 100, output: 10 },
      },
      { kind: "reply", text: "Filed one.", usage: { input: 200, output: 5 } },
    );
    const received: Array<Record<string, unknown>> = [];
    const tools = [writeTool("linear__create_issue", received)];

    const paused = await runtime.reply({ ...input(), tools });

    expect(paused.kind).toBe("paused");
    expect(received).toEqual([{ title: "Safari" }]);
    if (paused.kind !== "paused") return;
    await runtime.reply({ ...input(), tools, resume: { transcript: paused.transcript, result: "ENG-2 was created." } });
    const second = JSON.stringify(fake.requests[1]?.body);
    expect(second).toContain("ENG-2 was created.");
    expect(second).toContain("one action at a time");
  });

  // #709 (c2b): the images of the request's files go to a model that reads images. #1313: the half about a model that
  // does not is in gateway-runtime.adapter.int.test.ts, on DeepSeek V4 Pro: o3-mini has no price, and is not called.
  // fails if: an image does not reach a model that reads images, or goes with an earlier message
  it("the request's images go with it to a model that reads images", async () => {
    const runtime = await startRuntime();
    fake.willAnswer({ kind: "reply", text: "A board.", usage: { input: 1, output: 1 } });
    const images = [{ name: "Board.png", mediaType: "image/png", data: "iVBORw==" }];

    await runtime.reply({ ...input({ model: "gpt-6-luna" }), images });

    const sees = JSON.stringify(fake.requests[0]?.body);
    const lastInput = JSON.stringify(Object(fake.requests[0]?.body).input?.at(-1));
    const earlier = JSON.stringify(Object(fake.requests[0]?.body).input?.slice(0, -1));
    expect(earlier).not.toContain("iVBORw==");
    expect(lastInput).toContain("data:image/png;base64,iVBORw==");
    expect(sees).toContain("data:image/png;base64,iVBORw==");
    expect(sees).not.toContain("cannot see images");
  });

  // fails if: a request without images gains an image part or a note
  it("a request without images sends only its text", async () => {
    const runtime = await startRuntime();
    fake.willAnswer({ kind: "reply", text: "Ok.", usage: { input: 1, output: 1 } });

    await runtime.reply(input());

    const body = JSON.stringify(fake.requests.at(-1)?.body);
    expect(body).not.toContain("input_image");
    expect(body).not.toContain("cannot see images");
  });

  // fails if: the session id does not reach the provider as its prompt cache key, or a reply without one sends a key
  // (#984)
  it("a session id goes to the provider as its prompt cache key; without one, no key goes", async () => {
    const runtime = await startRuntime();
    fake.willAnswer(
      { kind: "reply", text: "Ok.", usage: { input: 1, output: 1 } },
      { kind: "reply", text: "Ok.", usage: { input: 1, output: 1 } },
    );

    await runtime.reply({ ...input(), sessionId: "room-and-agent-digest" });
    await runtime.reply(input());

    expect(Object(fake.requests[0]?.body).prompt_cache_key).toBe("room-and-agent-digest");
    expect(Object(fake.requests[1]?.body)).not.toHaveProperty("prompt_cache_key");
  });

  // fails if: a model's window is not the provider catalog's, or a model it does not list gets one (#984)
  it("tells each model's window by the provider's catalog, none for a model it does not list", async () => {
    const runtime = await startRuntime();

    const models = ["gpt-4.1", "gpt-5", "no-such-model"];
    expect(models.map((model) => runtime.contextWindow(model))).toEqual([1_047_576, 400_000, undefined]);
  });

  // fails if: a model that sees images is told it cannot, or one that cannot, or one not offered, is told it can
  it("tells which models see images, by the provider's catalog", async () => {
    const runtime = await startRuntime();

    const models = ["gpt-4.1", "gpt-5-mini", "o3-mini", "no-such-model", "gpt-6.1-sol", "claude-sonnet-4-6"];
    expect(models.map((model) => runtime.readsImages(model))).toEqual([true, true, false, false, true, true]);
  });

  // fails if: a paused reply's transcript, which goes back to the workflow and into Temporal's history, keeps a file's
  // image or text (#709 c2b review B1), or the reply cannot go on from it
  it("a paused reply's transcript names the request's files instead of keeping their image or text", async () => {
    const runtime = await startRuntime();
    fake.willAnswer(
      { kind: "tool_call", name: "linear__create_issue", args: { title: "Safari" }, usage: { input: 100, output: 10 } },
      { kind: "reply", text: "Filed ENG-2.", usage: { input: 200, output: 5 } },
    );
    const tools = [writeTool("linear__create_issue", [])];
    const request = [
      "[Maya]: file this",
      '<attachment name="Plan.md" cut="true">',
      "zqsecretplan with spaces",
      "and a second line",
      "</attachment>",
      "between the files",
      '<attachment name="Notes \\"v2\\".md">',
      "zqsecretnotes",
      "</attachment>",
      '<attachment name="Board.png" image="sent with this message" />',
    ].join("\n");
    const images = [{ name: "Board.png", mediaType: "image/png", data: "zqsecretimageAAAA" }];

    const paused = await runtime.reply({ ...input({ model: "gpt-4.1" }), messages: [request], images, tools });

    expect(paused.kind).toBe("paused");
    if (paused.kind !== "paused") return;
    const transcript = JSON.stringify(paused.transcript);
    expect(transcript).not.toContain("zqsecretplan");
    expect(transcript).not.toContain("zqsecretnotes");
    expect(transcript).toContain("between the files");
    expect(transcript).toContain('<attachment name=\\"Notes \\\\\\"v2\\\\\\".md\\" omitted=\\"after a pause\\" />');
    expect(transcript).toContain('"type":"toolCall"');
    expect(transcript).not.toContain("zqsecretimage");
    expect(transcript).toContain('<attachment name=\\"Plan.md\\" omitted=\\"after a pause\\" />');
    expect(transcript).toContain('<attachment name=\\"Board.png\\" image=\\"sent with this message\\" />');
    expect(transcript).toContain("[An image sent with this message is not kept after a pause]");
    const resumed = await runtime.reply({
      ...input({ model: "gpt-4.1" }),
      tools,
      resume: { transcript: JSON.parse(transcript), result: "ENG-2 was created." },
    });
    expect(resumed).toMatchObject({ kind: "finished", text: "Filed ENG-2." });
  });

  // fails if: a paused reply that pauses again breaks on a message of plain text, or loses it
  it("a reply that goes on and pauses again keeps a message of plain text as it was", async () => {
    const runtime = await startRuntime();
    fake.willAnswer({
      kind: "tool_call",
      name: "linear__create_issue",
      args: { title: "Again" },
      usage: { input: 100, output: 10 },
    });
    const tools = [writeTool("linear__create_issue", [])];
    const transcript = {
      messages: [
        { role: "user", content: "[Maya]: plain text", timestamp: 0 },
        {
          role: "assistant",
          content: [
            { type: "toolCall", id: "call_0|fc_0", name: "linear__create_issue", arguments: { title: "First" } },
          ],
          api: "openai-responses",
          provider: "openai",
          model: "gpt-4.1",
          usage: {
            input: 1,
            output: 1,
            cacheRead: 0,
            cacheWrite: 0,
            reasoning: 0,
            totalTokens: 2,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          stopReason: "toolUse",
          timestamp: 0,
        },
        {
          role: "toolResult",
          toolCallId: "call_0|fc_0",
          toolName: "linear__create_issue",
          content: [{ type: "text", text: "This action waits for an approval." }],
          isError: false,
          timestamp: 0,
        },
      ],
      pausedCallId: "call_0|fc_0",
    };

    const again = await runtime.reply({
      ...input({ model: "gpt-4.1" }),
      tools,
      resume: { transcript, result: "Created." },
    });

    expect(again.kind).toBe("paused");
    if (again.kind !== "paused") return;
    expect(JSON.stringify(again.transcript)).toContain('"content":"[Maya]: plain text"');
  });
});
