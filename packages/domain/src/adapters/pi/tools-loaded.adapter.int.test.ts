import { afterEach, describe, expect, it } from "vitest";
import type { AgentTool, AgentToolOutput } from "../../ports/agent-runtime.ts";
import { FakeLlmGateway } from "../../testing/fakes/llm-gateway.ts";
import { FakeOpenAiResponses } from "../../testing/fakes/openai-responses.ts";
import { createPiAgentRuntime } from "./pi-agent-runtime.ts";

// #1403 (ADR-0167): a tool's result loads deferred tools, which the model may call from its next call on. The real
// adapter and the real provider SDK, with the provider faked at the network edge.

let openai: FakeOpenAiResponses | undefined;
let gateway: FakeLlmGateway | undefined;

afterEach(async () => {
  await openai?.stop();
  await gateway?.stop();
  openai = undefined;
  gateway = undefined;
});

async function directRuntime() {
  openai = new FakeOpenAiResponses();
  const baseUrl = await openai.start();
  return { runtime: createPiAgentRuntime({ apiKey: "test-key", baseUrl }), fake: openai };
}

/** #1225 (ADR-0141): Anthropic's and DeepSeek's models are reached only through the LLM gateway. */
async function gatewayRuntime() {
  gateway = new FakeLlmGateway();
  gateway.models = ["claude-opus-5-5", "deepseek-v4-pro"];
  const url = await gateway.start();
  const fake = gateway;
  const calls = () => fake.requests.filter((each) => each.path !== "/v1/models").map((each) => each.body);
  return { runtime: createPiAgentRuntime({ apiKey: "test-key", gateway: { url, apiKey: "gw-key" } }), fake, calls };
}

const input = (model: string) => ({
  systemPrompt: "You are Atlas.",
  messages: ["[Maya]: list the open issues of ENG"],
  model,
  signal: new AbortController().signal,
  afterModelCall: () => true,
  mayCallModelAgain: () => true,
  onProgress: () => undefined,
});

const LIST_ISSUES = "linear_acme__list_issues";
const CREATE_ISSUE = "linear_acme__create_issue";

/** The tools of a Run with on-demand operations: a finder that loads, and deferred operations. */
function toolsOfRun(
  received: Array<{ name: string; args: Record<string, unknown> }>,
  loads: string[] = [LIST_ISSUES, "not_a_tool"],
): AgentTool[] {
  const operation = (name: string, output: AgentToolOutput, write?: true): AgentTool => ({
    name,
    description: `The operation ${name}.`,
    inputSchema: { type: "object", properties: { team: { type: "string" } } },
    deferred: true,
    ...(write && { write }),
    async execute(args: Record<string, unknown>) {
      received.push({ name, args });
      return output;
    },
  });
  return [
    {
      name: "find_operations",
      description: "Finds operations of the Tools.",
      parameters: { query: { description: "What to look for." } },
      async execute(args: Record<string, string>) {
        received.push({ name: "find_operations", args });
        return { content: "Loaded.", resultCount: 1, load: loads };
      },
    },
    operation(LIST_ISSUES, { content: "ENG-1 is open.", resultCount: 1, outcome: "ok" }),
    operation(CREATE_ISSUE, { content: "Waits for an approval.", resultCount: 0, outcome: "needs_approval" }, true),
  ];
}

/** The names of the functions a Responses request declares at its top. */
const topToolsOf = (body: unknown): string[] =>
  (Array.isArray(Object(body).tools) ? Object(body).tools : []).map((tool: { name: string }) => tool.name);

/** The names of the tools the `additional_tools` items of a Responses request add, in order. */
const additionalToolsOf = (body: unknown): string[] =>
  (Array.isArray(Object(body).input) ? Object(body).input : [])
    .filter((item: { type?: string }) => item.type === "additional_tools")
    .flatMap((item: { tools: Array<{ name: string }> }) => item.tools.map((tool) => tool.name));

/** The names of the tools Anthropic's `tool_addition` blocks of a Messages request add, in order. */
const toolAdditionsOf = (body: unknown): string[] =>
  (Array.isArray(Object(body).messages) ? Object(body).messages : [])
    .flatMap((message: { content?: unknown }) => (Array.isArray(message.content) ? message.content : []))
    .filter((block: { type?: string }) => block.type === "tool_addition")
    .map((block: { tool: { definition: { name: string } } }) => block.tool.definition.name);

/** The names of the functions a Chat Completions request declares. */
const functionsOf = (body: unknown): string[] =>
  (Array.isArray(Object(body).tools) ? Object(body).tools : []).map(
    (tool: { function: { name: string } }) => tool.function.name,
  );

describe("tools loaded in the middle of a Run", () => {
  // fails if: a deferred tool is declared before a result loads it, is callable in the same batch that loads it, is
  // not callable in the call after it, or GPT-6 Luna gets it in a changed top list instead of `additional_tools`
  it("a tool loaded at call N is callable at call N+1, not before, and GPT-6 Luna gets it in additional_tools", async () => {
    const { runtime, fake } = await directRuntime();
    fake.willAnswer(
      {
        kind: "tool_calls",
        calls: [
          { name: "find_operations", args: { query: "issues" } },
          { name: LIST_ISSUES, args: { team: "too soon" } },
        ],
        usage: { input: 100, output: 10 },
      },
      { kind: "tool_call", name: LIST_ISSUES, args: { team: "ENG" }, usage: { input: 200, output: 10 } },
      { kind: "reply", text: "ENG-1 is open.", usage: { input: 300, output: 5 } },
    );
    const received: Array<{ name: string; args: Record<string, unknown> }> = [];
    const loaded: number[] = [];

    const reply = await runtime.reply({
      ...input("gpt-6-luna"),
      tools: toolsOfRun(received),
      onToolsLoaded: (count) => loaded.push(count),
    });

    expect(reply).toMatchObject({ kind: "finished", text: "ENG-1 is open." });
    expect(received).toEqual([
      { name: "find_operations", args: { query: "issues" } },
      { name: LIST_ISSUES, args: { team: "ENG" } },
    ]);
    expect(loaded).toEqual([1]);
    const [first, second, third] = fake.requests.map((request) => request.body);
    expect(topToolsOf(first)).toEqual(["find_operations"]);
    expect(additionalToolsOf(first)).toEqual([]);
    expect(topToolsOf(second)).toEqual(["find_operations"]);
    expect(additionalToolsOf(second)).toEqual([LIST_ISSUES]);
    expect(topToolsOf(third)).toEqual(["find_operations"]);
    expect(additionalToolsOf(third)).toEqual([LIST_ISSUES]);
  });

  // #1404 (ADR-0167): pi answers a call of an undeclared tool as unknown, before any hook; the adapter gives that call
  // the domain's answer for a deferred tool with one, which loads it.
  // fails if: a deferred tool called by its exact name stays unknown, runs before it is declared, or the model is told
  // "not found" instead of the domain's answer
  it("a deferred tool called by its exact name loads, and is callable from the next call on", async () => {
    const { runtime, fake } = await directRuntime();
    fake.willAnswer(
      { kind: "tool_call", name: LIST_ISSUES, args: { team: "ENG" }, usage: { input: 100, output: 10 } },
      { kind: "tool_call", name: LIST_ISSUES, args: { team: "ENG" }, usage: { input: 200, output: 10 } },
      { kind: "reply", text: "ENG-1 is open.", usage: { input: 300, output: 5 } },
    );
    const received: Array<{ name: string; args: Record<string, unknown> }> = [];
    const tools = toolsOfRun(received).map((tool) =>
      tool.name === LIST_ISSUES
        ? {
            ...tool,
            whenUndeclared: async () => ({
              content: `Loaded ${LIST_ISSUES}: call it again to use it.`,
              resultCount: 1,
              load: [LIST_ISSUES],
            }),
          }
        : tool,
    );
    const loaded: number[] = [];

    const reply = await runtime.reply({ ...input("gpt-6-luna"), tools, onToolsLoaded: (count) => loaded.push(count) });

    expect(reply).toMatchObject({ kind: "finished", text: "ENG-1 is open." });
    expect(received).toEqual([{ name: LIST_ISSUES, args: { team: "ENG" } }]);
    expect(loaded).toEqual([1]);
    const [first, second] = fake.requests.map((request) => request.body);
    expect(additionalToolsOf(first)).toEqual([]);
    expect(additionalToolsOf(second)).toEqual([LIST_ISSUES]);
    expect(JSON.stringify(second)).toContain(`Loaded ${LIST_ISSUES}: call it again to use it.`);
    expect(JSON.stringify(second)).not.toContain("not found");
  });

  // fails if: a deferred tool without an answer of its own, called by name, is loaded anyway
  it("a deferred tool without an answer for a call by name stays unknown", async () => {
    const { runtime, fake } = await directRuntime();
    fake.willAnswer(
      { kind: "tool_call", name: LIST_ISSUES, args: { team: "ENG" }, usage: { input: 100, output: 10 } },
      { kind: "reply", text: "I cannot.", usage: { input: 200, output: 5 } },
    );
    const received: Array<{ name: string; args: Record<string, unknown> }> = [];

    await runtime.reply({ ...input("gpt-6-luna"), tools: toolsOfRun(received) });

    const second = fake.requests[1]?.body;
    expect(additionalToolsOf(second)).toEqual([]);
    expect(JSON.stringify(second)).toContain(`Tool ${LIST_ISSUES} not found`);
    expect(received).toEqual([]);
  });

  // fails if: a resume after an approval forgets what was loaded before the pause (the model calls a tool it no longer
  // has), declares it twice, or the transcript does not keep the names through JSON (Temporal's history)
  // #1404 (ADR-0167): fails if a second pause forgets a name loaded before the first one whose tool left meanwhile, so
  // a later resume could load past the Run's limit
  it("a second pause keeps every name loaded in the Run, one the tools no longer have included", async () => {
    const { runtime, fake } = await directRuntime();
    fake.willAnswer(
      { kind: "tool_call", name: "find_operations", args: { query: "issues" }, usage: { input: 100, output: 10 } },
      { kind: "tool_call", name: CREATE_ISSUE, args: { team: "ENG" }, usage: { input: 200, output: 10 } },
      { kind: "tool_call", name: CREATE_ISSUE, args: { team: "OPS" }, usage: { input: 300, output: 10 } },
    );
    const received: Array<{ name: string; args: Record<string, unknown> }> = [];
    const tools = toolsOfRun(received, [CREATE_ISSUE, LIST_ISSUES]);
    const first = await runtime.reply({ ...input("gpt-6-luna"), tools });
    if (first.kind !== "paused") throw new Error("the reply did not pause");

    const second = await runtime.reply({
      ...input("gpt-6-luna"),
      tools: tools.filter((tool) => tool.name !== LIST_ISSUES),
      resume: { transcript: JSON.parse(JSON.stringify(first.transcript)), result: "ENG-2 was created." },
    });

    if (second.kind !== "paused") throw new Error("the resumed reply did not pause");
    expect(second.transcript.loaded).toEqual([CREATE_ISSUE, LIST_ISSUES]);
    const declared = [...topToolsOf(fake.requests[2]?.body), ...additionalToolsOf(fake.requests[2]?.body)];
    expect(declared).not.toContain(LIST_ISSUES);
  });

  it("a resume after an approval keeps the tools loaded before the pause, declared from its first call", async () => {
    const { runtime, fake } = await directRuntime();
    fake.willAnswer(
      { kind: "tool_call", name: "find_operations", args: { query: "issues" }, usage: { input: 100, output: 10 } },
      { kind: "tool_call", name: CREATE_ISSUE, args: { team: "ENG" }, usage: { input: 200, output: 10 } },
      { kind: "tool_call", name: LIST_ISSUES, args: { team: "ENG" }, usage: { input: 300, output: 10 } },
      { kind: "reply", text: "Filed ENG-2; ENG-1 is open.", usage: { input: 400, output: 5 } },
    );
    const received: Array<{ name: string; args: Record<string, unknown> }> = [];
    const tools = toolsOfRun(received, [CREATE_ISSUE, LIST_ISSUES]);
    const loaded: number[] = [];

    const paused = await runtime.reply({
      ...input("gpt-6-luna"),
      tools,
      onToolsLoaded: (count) => loaded.push(count),
    });

    expect(paused.kind).toBe("paused");
    if (paused.kind !== "paused") return;
    const transcript = JSON.parse(JSON.stringify(paused.transcript));
    expect(transcript.loaded).toEqual([CREATE_ISSUE, LIST_ISSUES]);
    const resumed = await runtime.reply({
      ...input("gpt-6-luna"),
      tools,
      onToolsLoaded: (count) => loaded.push(count),
      resume: { transcript, result: "ENG-2 was created." },
    });

    expect(resumed).toMatchObject({ kind: "finished", text: "Filed ENG-2; ENG-1 is open." });
    expect(received.map((each) => each.name)).toEqual(["find_operations", CREATE_ISSUE, LIST_ISSUES]);
    expect(loaded).toEqual([2]);
    const third = fake.requests[2]?.body;
    expect([...topToolsOf(third), ...additionalToolsOf(third)].sort()).toEqual(
      ["find_operations", CREATE_ISSUE, LIST_ISSUES].sort(),
    );
  });

  // fails if: Claude gets a loaded tool in a changed top list (its cached prefix lost) instead of a `tool_addition`
  // block, or cannot call it at the next call
  it("Claude gets a loaded tool in a tool_addition block, and its top list does not change", async () => {
    const { runtime, fake, calls } = await gatewayRuntime();
    fake.willAnswer(
      { kind: "anthropic", text: "", toolCall: { name: "find_operations", args: { query: "issues" } } },
      { kind: "anthropic", text: "", toolCall: { name: LIST_ISSUES, args: { team: "ENG" } } },
      { kind: "anthropic", text: "ENG-1 is open." },
    );
    const received: Array<{ name: string; args: Record<string, unknown> }> = [];

    const reply = await runtime.reply({ ...input("claude-opus-5-5"), tools: toolsOfRun(received) });

    expect(reply).toMatchObject({ kind: "finished", text: "ENG-1 is open." });
    expect(received.map((each) => each.name)).toEqual(["find_operations", LIST_ISSUES]);
    const [first, second, third] = calls();
    const topOf = (body: unknown) => topToolsOf(body).filter((name) => name !== "__pi_deferred_placeholder__");
    expect(topOf(first)).toEqual(["find_operations"]);
    expect(topToolsOf(second)).toEqual(topToolsOf(first));
    expect(topToolsOf(third)).toEqual(topToolsOf(first));
    expect(toolAdditionsOf(first)).toEqual([]);
    expect(toolAdditionsOf(second)).toEqual([LIST_ISSUES]);
  });

  // fails if: DeepSeek, whose API has no way to add a tool mid-conversation, is not sent the whole current list once a
  // tool is loaded, so it cannot call it
  it("DeepSeek gets the whole current list again once a tool is loaded", async () => {
    const { runtime, fake, calls } = await gatewayRuntime();
    fake.willAnswer(
      { kind: "deepseek", text: "", toolCall: { name: "find_operations", args: { query: "issues" } } },
      { kind: "deepseek", text: "", toolCall: { name: LIST_ISSUES, args: { team: "ENG" } } },
      { kind: "deepseek", text: "ENG-1 is open." },
    );
    const received: Array<{ name: string; args: Record<string, unknown> }> = [];

    const reply = await runtime.reply({ ...input("deepseek-v4-pro"), tools: toolsOfRun(received) });

    expect(reply).toMatchObject({ kind: "finished", text: "ENG-1 is open." });
    expect(received).toEqual([
      { name: "find_operations", args: { query: "issues" } },
      { name: LIST_ISSUES, args: { team: "ENG" } },
    ]);
    const [first, second] = calls();
    expect(functionsOf(first)).toEqual(["find_operations"]);
    expect(functionsOf(second)).toEqual(["find_operations", LIST_ISSUES]);
  });
});
