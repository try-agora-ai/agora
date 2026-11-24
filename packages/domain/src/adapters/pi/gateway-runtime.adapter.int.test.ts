import { mkdtemp, rm } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AgentRuntimeError } from "../../ports/agent-runtime.ts";
import { FakeLlmGateway } from "../../testing/fakes/llm-gateway.ts";
import { FakeOpenAiResponses } from "../../testing/fakes/openai-responses.ts";
import { createPiAgentRuntime } from "./pi-agent-runtime.ts";

// #1225 (ADR-0141): the runs by API key through the LLM gateway, with the gateway and OpenAI faked at the network edge.

let gateway: FakeLlmGateway;
let openai: FakeOpenAiResponses | undefined;
const closers: Array<() => Promise<void>> = [];

/** Every model of the catalog, as the gateway lists them once the founder created them all. */
const ALL = [
  "gpt-6.2-astra",
  "gpt-6.2-sol",
  "gpt-6.1-terra",
  "gpt-6.1-sol",
  "gpt-6-astra",
  "gpt-6-sol",
  "gpt-6-luna",
  "claude-fable-5-2",
  "claude-opus-5-5",
  "claude-sonnet-5-5",
  "claude-haiku-5-5",
  "deepseek-v4-pro",
  "deepseek-flash",
];

async function startRuntime() {
  gateway = new FakeLlmGateway();
  gateway.models = ALL;
  const url = await gateway.start();
  return createPiAgentRuntime({ apiKey: "sk-openai-direct", gateway: { url, apiKey: "sk-gateway-test" } });
}

afterEach(async () => {
  await gateway?.stop();
  await openai?.stop();
  openai = undefined;
  for (const close of closers.splice(0)) await close();
});

const input = (model: string) => ({
  systemPrompt: "You are Atlas.",
  messages: ["[Maya]: sum it up"],
  model,
  signal: new AbortController().signal,
  afterModelCall: () => true,
  mayCallModelAgain: () => true,
  onProgress: () => undefined,
});

/** The calls to a model the gateway got, without its listings of Models. */
const calls = () => gateway.requests.filter((each) => each.path !== "/v1/models");

/** The runtime's error the reply failed with; anything else fails the test. */
async function failureOf(promise: Promise<unknown>): Promise<AgentRuntimeError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AgentRuntimeError) return error;
    throw error;
  }
  throw new Error("the reply did not fail");
}

describe("the pi agent runtime through the LLM gateway", () => {
  // fails if: an OpenAI model by API key skips the gateway, goes with the provider's key, or lets the gateway keep the
  // conversation in its request log
  it("an OpenAI model goes to the gateway's Responses API with the gateway's key and without content logging", async () => {
    const runtime = await startRuntime();
    gateway.willAnswer({
      kind: "openai",
      answer: { kind: "reply", text: "Ship Friday.", usage: { input: 1, output: 1 } },
    });

    const reply = await runtime.reply(input("gpt-6-luna"));

    expect(reply).toEqual(expect.objectContaining({ kind: "finished", text: "Ship Friday." }));
    const sent = calls()[0];
    expect([sent?.path, sent?.headers.authorization, sent?.headers["x-antirion-log-content"]]).toEqual([
      "/v1/responses",
      "Bearer sk-gateway-test",
      "false",
    ]);
    expect(JSON.stringify(sent?.body)).toContain('"model":"gpt-6-luna"');
  });

  // fails if: an OpenAI model of the catalog, the offer of every workspace, does not run through the gateway (#1286)
  it.each(ALL.filter((model) => model.startsWith("gpt-")))("%s runs through the gateway", async (model) => {
    const runtime = await startRuntime();
    gateway.willAnswer({
      kind: "openai",
      answer: { kind: "reply", text: "Ship Friday.", usage: { input: 1, output: 1 } },
    });

    const reply = await runtime.reply(input(model));

    expect(reply).toEqual(expect.objectContaining({ kind: "finished", text: "Ship Friday." }));
    expect([calls()[0]?.path, JSON.stringify(calls()[0]?.body).includes(`"model":"${model}"`)]).toEqual([
      "/v1/responses",
      true,
    ]);
  });

  // fails if: a tool call streamed through the gateway does not reach the tool, or its result not the next call
  it("a tool call streamed through the gateway runs the tool, and its result goes back through the gateway", async () => {
    const runtime = await startRuntime();
    gateway.willAnswer(
      {
        kind: "openai",
        answer: {
          kind: "tool_call",
          name: "search_library",
          args: { query: "Friday" },
          usage: { input: 1, output: 1 },
        },
      },
      { kind: "openai", answer: { kind: "reply", text: "Found it.", usage: { input: 1, output: 1 } } },
    );
    const queries: unknown[] = [];

    const reply = await runtime.reply({
      ...input("gpt-6-sol"),
      tools: [
        {
          name: "search_library",
          description: "Searches the Room's documents.",
          parameters: { query: { description: "What to look for." } },
          execute: async (args: Record<string, string>) => {
            queries.push(args.query);
            return { content: "The plan says Friday.", resultCount: 1 };
          },
        },
      ],
    });

    expect(reply).toEqual(expect.objectContaining({ kind: "finished", text: "Found it." }));
    expect(queries).toEqual(["Friday"]);
    expect(JSON.stringify(calls()[1]?.body)).toContain("The plan says Friday.");
  });

  // fails if: a model pi 1.1.0 does not list (newer than it) cannot run, or runs with another model's id
  it("a catalog model newer than pi runs with its own id", async () => {
    const runtime = await startRuntime();
    gateway.willAnswer({ kind: "openai", answer: { kind: "reply", text: "Ok.", usage: { input: 1, output: 1 } } });

    await runtime.reply(input("gpt-6.2-sol"));

    expect(JSON.stringify(calls()[0]?.body)).toContain('"model":"gpt-6.2-sol"');
    expect(runtime.contextWindow("gpt-6.2-sol")).toBe(272000);
    expect(runtime.readsImages("claude-fable-5-2")).toBe(true);
  });

  // fails if: an Anthropic model does not go to the gateway's Messages API with the gateway's key
  it("an Anthropic model goes to the gateway's Messages API", async () => {
    const runtime = await startRuntime();
    gateway.willAnswer({ kind: "anthropic", text: "Ship Friday." });

    const reply = await runtime.reply(input("claude-sonnet-5-5"));

    expect(reply).toEqual(expect.objectContaining({ kind: "finished", text: "Ship Friday." }));
    const sent = calls()[0];
    // Anthropic's SDK asks for its beta features in the query (`?beta=true`); the gateway routes by the path.
    expect([sent?.path.split("?")[0], sent?.headers["x-api-key"], sent?.headers["x-antirion-log-content"]]).toEqual([
      "/v1/messages",
      "sk-gateway-test",
      "false",
    ]);
  });

  // fails if: a DeepSeek model does not go to the gateway's Chat Completions with the gateway's key
  it("a DeepSeek model goes to the gateway's Chat Completions", async () => {
    const runtime = await startRuntime();
    gateway.willAnswer({ kind: "deepseek", text: "Ship Friday." });

    const reply = await runtime.reply(input("deepseek-flash"));

    expect(reply).toEqual(expect.objectContaining({ kind: "finished", text: "Ship Friday." }));
    const sent = calls()[0];
    expect([sent?.path, sent?.headers.authorization]).toEqual(["/v1/chat/completions", "Bearer sk-gateway-test"]);
  });

  // #709 (c2b), moved here by #1313: DeepSeek V4 Pro is the one model with a price that does not read images.
  // fails if: an image reaches a model that does not read images, or goes unsaid there
  it("the request's images are named to a model that does not read images", async () => {
    const runtime = await startRuntime();
    gateway.willAnswer({ kind: "deepseek", text: "A board." });
    const images = [{ name: "Board.png", mediaType: "image/png", data: "iVBORw==" }];

    await runtime.reply({ ...input("deepseek-v4-pro"), images });

    const blind = JSON.stringify(calls()[0]?.body);
    expect(blind).not.toContain("iVBORw==");
    expect(blind).toContain("[Board.png is an image; this model cannot see images]");
  });

  // fails if: the gateway's own refusal (a model it has no deployment of) reads as the provider's, is tried again, or
  // carries the text of the answer, which may echo the conversation (ADR-0014)
  it("a model the gateway does not have fails as the gateway's refusal, not retried, without its text", async () => {
    const runtime = await startRuntime();
    gateway.willAnswer({
      kind: "error",
      status: 404,
      said: "The model `gpt-6-astra` does not exist [Maya]: sum it up",
    });

    const failure = await failureOf(runtime.reply(input("gpt-6-astra")));

    expect([failure.failedAt, failure.status, failure.retryable]).toEqual(["gateway", 404, false]);
    expect(failure.message).toBe("The call to the model failed at the LLM gateway with status 404");
  });

  // fails if: the provider's failure passed on by the gateway reads as the gateway's, or loses the provider's status
  it("a provider's failure through the gateway fails as the provider's, with the provider's status", async () => {
    const runtime = await startRuntime();
    gateway.willAnswer(
      { kind: "error", status: 502, upstreamStatus: 503, said: "overloaded [Maya]: sum it up" },
      { kind: "error", status: 502, upstreamStatus: 503, said: "overloaded" },
      { kind: "error", status: 502, upstreamStatus: 503, said: "overloaded" },
      { kind: "error", status: 502, upstreamStatus: 503, said: "overloaded" },
    );

    const failure = await failureOf(runtime.reply(input("gpt-6-luna")));

    expect([failure.failedAt, failure.status, failure.retryable]).toEqual(["provider", 503, true]);
    expect(failure.message).toBe("The call to the model failed with status 503");
  });

  // fails if: a gateway that is down fails as the provider, or as something trying again cannot help
  it("a gateway that is down fails as the gateway, without a status, and may be tried again", async () => {
    const holder = createServer();
    await new Promise<void>((resolve) => holder.listen(0, "127.0.0.1", resolve));
    const address = holder.address();
    if (address === null || typeof address === "string") throw new Error("no port");
    await new Promise<void>((resolve) => holder.close(() => resolve()));
    gateway = new FakeLlmGateway();
    await gateway.start();
    const runtime = createPiAgentRuntime({
      apiKey: "sk-openai-direct",
      gateway: { url: `http://127.0.0.1:${address.port}`, apiKey: "sk-gateway-test" },
    });

    const failure = await failureOf(runtime.reply(input("gpt-6-luna")));

    expect([failure.failedAt, failure.status, failure.retryable]).toEqual(["gateway", undefined, true]);
    expect(failure.message).toBe("The call to the model failed at the LLM gateway without an HTTP status");
  });

  // fails if: a Run that began on a model retired since (#1309: its agent moved to GPT-6 Luna) breaks once the model
  // leaves the catalog, instead of finishing on OpenAI directly
  it("an OpenAI model outside the catalog goes to OpenAI directly, with OpenAI's key, even with the gateway on", async () => {
    openai = new FakeOpenAiResponses();
    const baseUrl = await openai.start();
    gateway = new FakeLlmGateway();
    const url = await gateway.start();
    const runtime = createPiAgentRuntime({ apiKey: "sk-openai-direct", baseUrl, gateway: { url, apiKey: "sk-gw" } });
    openai.willAnswer({ kind: "reply", text: "Ok.", usage: { input: 1, output: 1 } });

    await runtime.reply(input("gpt-5-mini"));

    expect(openai.requests.map((each) => each.authorization)).toEqual(["Bearer sk-openai-direct"]);
    expect(gateway.requests).toEqual([]);
  });

  // fails if: turning the gateway on before it has a model an agent already uses breaks that agent's runs, which
  // could go on directly (#1225, review)
  it("an OpenAI model the gateway does not list yet goes to OpenAI directly", async () => {
    openai = new FakeOpenAiResponses();
    const baseUrl = await openai.start();
    gateway = new FakeLlmGateway();
    gateway.models = ["claude-opus-5-5"];
    const url = await gateway.start();
    const runtime = createPiAgentRuntime({ apiKey: "sk-openai-direct", baseUrl, gateway: { url, apiKey: "sk-gw" } });
    openai.willAnswer({ kind: "reply", text: "Ok.", usage: { input: 1, output: 1 } });

    await runtime.reply(input("gpt-6-luna"));

    expect(openai.requests.map((each) => each.authorization)).toEqual(["Bearer sk-openai-direct"]);
    expect(gateway.requests.map((each) => each.path)).toEqual(["/v1/models"]);
  });

  // fails if: a model of another provider the gateway does not list is sent to it anyway, or to OpenAI
  it("a model of another provider the gateway does not list is unavailable", async () => {
    gateway = new FakeLlmGateway();
    gateway.models = ["gpt-6-luna"];
    const url = await gateway.start();
    const runtime = createPiAgentRuntime({ apiKey: "sk-openai-direct", gateway: { url, apiKey: "sk-gw" } });

    const failure = await failureOf(runtime.reply(input("deepseek-flash")));

    expect([failure.unavailable, failure.retryable]).toEqual([true, false]);
    expect(gateway.requests.map((each) => each.path)).toEqual(["/v1/models"]);
  });

  // fails if: without the gateway an Anthropic model goes to Anthropic with OpenAI's key instead of failing as
  // unavailable
  it("without the gateway, a model of another provider is unavailable", async () => {
    const runtime = createPiAgentRuntime({ apiKey: "sk-openai-direct" });

    const failure = await failureOf(runtime.reply(input("claude-opus-5-5")));

    expect([failure.unavailable, failure.retryable]).toEqual([true, false]);
  });
});

describe("a workspace whose subscription covers a model the gateway also serves (#1292)", () => {
  /** The runtime with the gateway and the workspace's Codex subscription, whose calls a counting server refuses. */
  async function startWithSubscription() {
    gateway = new FakeLlmGateway();
    gateway.models = ALL;
    const url = await gateway.start();
    const directory = await mkdtemp(join(tmpdir(), "agora-1292-"));
    closers.push(() => rm(directory, { recursive: true, force: true }));
    const subscription = { calls: 0 };
    const server = createHttpServer((_req, res) => {
      subscription.calls++;
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "invalid token", type: "invalid_request_error" } }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    closers.push(async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No fake address");
    const account = Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "test" } }));
    const runtime = createPiAgentRuntime({
      apiKey: "sk-openai-direct",
      baseUrl: `http://127.0.0.1:${address.port}`,
      gateway: { url, apiKey: "sk-gateway-test" },
      subscriptions: {
        directory,
        workspaceIds: ["internal"],
        codex: JSON.stringify({
          type: "oauth",
          access: `a.${account.toString("base64url")}.b`,
          refresh: "unused",
          expires: 4102444800000,
        }),
      },
    });
    return { runtime, subscription };
  }

  // fails if: an agent configured by API key runs on the workspace's subscription instead of the gateway
  it("an agent by API key goes through the gateway", async () => {
    const { runtime, subscription } = await startWithSubscription();
    gateway.willAnswer({
      kind: "openai",
      answer: { kind: "reply", text: "Ship Friday.", usage: { input: 1, output: 1 } },
    });

    const reply = await runtime.reply({ ...input("gpt-6-luna"), workspaceId: "internal", modelAccess: "api" });

    expect(reply).toEqual(expect.objectContaining({ kind: "finished", text: "Ship Friday." }));
    expect(calls().map((each) => each.path)).toEqual(["/v1/responses"]);
    expect(subscription.calls).toBe(0);
  });

  // fails if: an agent by the subscription, or one written before #1292, leaves the subscription for the gateway
  it.each(["subscription", null] as const)("an agent with access %s goes by the subscription", async (modelAccess) => {
    const { runtime, subscription } = await startWithSubscription();

    const failure = await failureOf(runtime.reply({ ...input("gpt-6-luna"), workspaceId: "internal", modelAccess }));

    expect(failure.status).toBe(401);
    expect(subscription.calls).toBe(1);
    expect(calls()).toEqual([]);
  });
});
