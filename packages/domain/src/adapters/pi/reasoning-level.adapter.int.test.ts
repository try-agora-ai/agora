import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdDecompressSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentRuntimeInput } from "../../ports/agent-runtime.ts";
import { FakeLlmGateway } from "../../testing/fakes/llm-gateway.ts";
import { FakeOpenAiResponses } from "../../testing/fakes/openai-responses.ts";
import { createPiAgentRuntime } from "./pi-agent-runtime.ts";

// #1302: the agent version's reasoning level reaches each provider in its own format, on every path to the model
// (direct, the LLM gateway, the subscription); a model that cannot reason runs without it.

let gateway: FakeLlmGateway | undefined;
let openai: FakeOpenAiResponses | undefined;
const servers: Server[] = [];
const directories: string[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  await gateway?.stop();
  await openai?.stop();
  gateway = undefined;
  openai = undefined;
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

const input = (model: string, reasoningLevel?: AgentRuntimeInput["reasoningLevel"]): AgentRuntimeInput => ({
  workspaceId: "internal",
  systemPrompt: "You are Atlas.",
  messages: ["[Maya]: sum it up"],
  model,
  ...(reasoningLevel !== undefined && { reasoningLevel }),
  signal: new AbortController().signal,
  afterModelCall: () => true,
  mayCallModelAgain: () => true,
  onProgress: () => undefined,
});

/** The fields of a call to a model that carry its reasoning, in each provider's format, read from its JSON body. */
type SentBody = {
  reasoning?: unknown;
  reasoning_effort?: unknown;
  thinking?: unknown;
  output_config?: unknown;
  messages?: unknown[];
};
function bodyOf(body: unknown): SentBody {
  if (typeof body !== "object" || body === null) throw new Error("the call to the model had no JSON body");
  const field = (name: string): unknown => Reflect.get(body, name);
  const messages = field("messages");
  return {
    reasoning: field("reasoning"),
    reasoning_effort: field("reasoning_effort"),
    thinking: field("thinking"),
    output_config: field("output_config"),
    ...(Array.isArray(messages) && { messages }),
  };
}

async function throughGateway() {
  gateway = new FakeLlmGateway();
  gateway.models = ["gpt-6-luna", "claude-sonnet-5-5", "deepseek-flash"];
  const url = await gateway.start();
  const runtime = createPiAgentRuntime({ apiKey: "sk-openai-direct", gateway: { url, apiKey: "sk-gateway-test" } });
  const sent = () => bodyOf(gateway?.requests.filter((each) => each.path !== "/v1/models").at(-1)?.body);
  return { runtime, gateway, sent };
}

async function direct() {
  openai = new FakeOpenAiResponses();
  const runtime = createPiAgentRuntime({ apiKey: "sk-openai-direct", baseUrl: await openai.start() });
  const sent = () => bodyOf(openai?.requests.at(-1)?.body);
  return { runtime, openai, sent };
}

/** A subscription's provider faked on the network: it keeps each body and answers a short text. */
async function bySubscription(provider: "openai-codex" | "anthropic") {
  const bodies: unknown[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const payload = Buffer.concat(chunks);
    // Codex's transport compresses its bodies.
    const raw = request.headers["content-encoding"] === "zstd" ? zstdDecompressSync(payload) : payload;
    bodies.push(JSON.parse(raw.toString()));
    response.setHeader("content-type", "text/event-stream");
    const events =
      provider === "anthropic"
        ? [
            {
              type: "message_start",
              message: {
                id: "msg",
                type: "message",
                role: "assistant",
                model: "claude-sonnet-4-6",
                content: [],
                usage: { input_tokens: 10, output_tokens: 0 },
              },
            },
            { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
            { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
            { type: "content_block_stop", index: 0 },
            { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 5 } },
            { type: "message_stop" },
          ]
        : [
            {
              type: "response.output_item.added",
              output_index: 0,
              item: { type: "message", id: "msg", role: "assistant", content: [] },
            },
            {
              type: "response.content_part.added",
              output_index: 0,
              content_index: 0,
              part: { type: "output_text", text: "" },
            },
            { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: "ok" },
            {
              type: "response.completed",
              response: {
                id: "resp",
                status: "completed",
                output: [],
                usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
              },
            },
          ];
    response.end(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the fake provider is not on a TCP port");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const directory = await mkdtemp(join(tmpdir(), "agora-1302-"));
  directories.push(directory);
  const access =
    provider === "anthropic"
      ? "sk-ant-oat01-canary"
      : `a.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "test" } })).toString("base64url")}.b`;
  const original = globalThis.fetch;
  vi.stubGlobal("fetch", (url: string | URL | Request, init?: RequestInit) =>
    original(String(url).includes("/oauth/token") ? baseUrl : url, init),
  );
  const runtime = createPiAgentRuntime({
    apiKey: "api-canary",
    baseUrl,
    subscriptions: {
      directory,
      workspaceIds: ["internal"],
      [provider === "anthropic" ? "anthropic" : "codex"]: JSON.stringify({
        type: "oauth",
        access,
        refresh: "canary",
        expires: 4102444800000,
      }),
    },
  });
  return { runtime, sent: () => bodyOf(bodies.at(-1)) };
}

describe("the agent's reasoning level", () => {
  // fails if: the level does not reach OpenAI's Responses API through the gateway as its reasoning effort
  it("an OpenAI model through the gateway asks for the level as its reasoning effort", async () => {
    const { runtime, gateway, sent } = await throughGateway();
    gateway.willAnswer({ kind: "openai", answer: { kind: "reply", text: "Ok.", usage: { input: 1, output: 1 } } });

    await runtime.reply(input("gpt-6-luna", "low"));

    expect(sent().reasoning).toEqual({ effort: "low", summary: "auto" });
  });

  // fails if: DeepSeek through the gateway still gets its thinking disabled (#1302's cause), or a level it does not
  // have (`medium`) instead of the nearest one it has
  it.each([
    ["low", "low"],
    ["medium", "high"],
    ["high", "high"],
  ] as const)("a DeepSeek model through the gateway at %s turns thinking on with effort %s", async (level, effort) => {
    const { runtime, gateway, sent } = await throughGateway();
    gateway.willAnswer({ kind: "deepseek", text: "Ok." });

    await runtime.reply(input("deepseek-flash", level));

    expect([sent().thinking, sent().reasoning_effort]).toEqual([{ type: "enabled" }, effort]);
  });

  // fails if: an Anthropic model through the gateway does not run at the level asked for, or a model that cannot turn
  // its thinking off (Claude 5.5 has no `off`) is not run at the nearest level it has, `low`, but at the provider's
  // default, `high`. Claude 5.5 takes the effort as a system message after the conversation (its managed effort).
  it.each([
    ["medium", "medium"],
    ["off", "low"],
  ] as const)("an Anthropic model through the gateway at %s runs with effort %s", async (level, effort) => {
    const { runtime, gateway, sent } = await throughGateway();
    gateway.willAnswer({ kind: "anthropic", text: "Ok." });

    await runtime.reply(input("claude-sonnet-5-5", level));

    expect(sent().messages?.at(-1)).toEqual({ role: "system", content: [], output_config: { effort } });
  });

  // fails if: an OpenAI model that goes to OpenAI directly (a retired one) does not get the effort
  it("an OpenAI model sent directly asks for the level as its reasoning effort", async () => {
    const { runtime, openai, sent } = await direct();
    openai.willAnswer({ kind: "reply", text: "Ok.", usage: { input: 1, output: 1 } });

    await runtime.reply(input("gpt-5", "high"));

    expect(sent().reasoning).toEqual({ effort: "high", summary: "auto" });
  });

  // fails if: the subscription's Codex transport drops the level
  it("an OpenAI model by the subscription asks for the level as its reasoning effort", async () => {
    const { runtime, sent } = await bySubscription("openai-codex");

    await runtime.reply(input("gpt-5.3-codex", "medium"));

    expect(sent().reasoning).toMatchObject({ effort: "medium" });
  });

  // fails if: the subscription's Anthropic transport drops the level
  it("an Anthropic model by the subscription turns thinking on", async () => {
    const { runtime, sent } = await bySubscription("anthropic");

    await runtime.reply(input("claude-sonnet-4-6", "low"));

    expect(sent().thinking).toMatchObject({ type: "adaptive" });
    expect(sent().output_config).toEqual({ effort: "low" });
  });

  // fails if: `off` still asks DeepSeek to think, or the default of the port turns reasoning on for Agora's own calls
  it.each([["off" as const], [undefined]])("level %s keeps DeepSeek's thinking off", async (level) => {
    const { runtime, gateway, sent } = await throughGateway();
    gateway.willAnswer({ kind: "deepseek", text: "Ok." });

    await runtime.reply(input("deepseek-flash", level));

    expect([sent().thinking, sent().reasoning_effort]).toEqual([{ type: "disabled" }, undefined]);
  });

  // fails if: a model that cannot reason gets a reasoning field the provider refuses, or the run fails
  it("a model that cannot reason runs without a reasoning field", async () => {
    const { runtime, openai, sent } = await direct();
    openai.willAnswer({ kind: "reply", text: "Ship Friday.", usage: { input: 1, output: 1 } });

    const reply = await runtime.reply(input("gpt-4.1", "high"));

    expect(reply).toEqual(expect.objectContaining({ kind: "finished", text: "Ship Friday." }));
    expect(sent().reasoning).toBeUndefined();
  });

  // fails if: the reasoning tokens are not counted apart, or are taken out of the output's, which the cost counts
  it("counts the reasoning tokens inside the output's", async () => {
    const { runtime, openai } = await direct();
    openai.willAnswer({ kind: "reply", text: "Ok.", usage: { input: 10, output: 30, reasoning: 20 } });

    const reply = await runtime.reply(input("gpt-5", "low"));

    expect(reply.kind === "finished" && [reply.usage.outputTokens, reply.usage.reasoningTokens]).toEqual([30, 20]);
  });

  // fails if: the model's reasoning text reaches the reply that the Room posts (ADR-0014)
  it("the reasoning text never reaches the reply", async () => {
    const { runtime, gateway } = await throughGateway();
    gateway.willAnswer({
      kind: "deepseek",
      text: "Ship Friday.",
      reasoning: { text: "secret chain of thought", tokens: 12 },
    });

    const reply = await runtime.reply(input("deepseek-flash", "low"));

    expect(reply.kind === "finished" && [reply.text, reply.usage.reasoningTokens]).toEqual(["Ship Friday.", 12]);
  });
});
