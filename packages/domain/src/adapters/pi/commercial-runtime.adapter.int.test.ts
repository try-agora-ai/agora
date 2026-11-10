import { afterEach, beforeEach, expect, it } from "vitest";
import { FakeOpenAiResponses } from "../../testing/fakes/openai-responses.ts";
import { createPiAgentRuntime } from "./pi-agent-runtime.ts";

let fake: FakeOpenAiResponses;
beforeEach(() => {
  fake = new FakeOpenAiResponses();
});
afterEach(() => fake.stop());

const access = `a.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "test" } })).toString("base64url")}.b`;
const subscriptions = {
  directory: "/unused",
  workspaceIds: ["internal"],
  codex: JSON.stringify({ type: "oauth", access, refresh: "canary", expires: 4102444800000 }),
};

const input = (model: string, workspaceId?: string) => ({
  model,
  workspaceId,
  systemPrompt: "Answer briefly.",
  messages: ["Hi."],
  signal: new AbortController().signal,
  afterModelCall: () => true,
  mayCallModelAgain: () => true,
  onProgress: () => undefined,
});

// fails if: recognizing a subscription model prevents an unconfigured workspace from calling the commercial API
it.each(["gpt-6-luna", "gpt-6-sol", "gpt-6-astra", "gpt-6.1-sol", "gpt-5.6-luna"])(
  "%s uses the commercial Responses endpoint without a workspace subscription",
  async (model) => {
    const runtime = createPiAgentRuntime({ apiKey: "commercial-test-key", baseUrl: await fake.start() });
    fake.willAnswer({ kind: "reply", text: "Ok.", usage: { input: 10, output: 2 } });

    await expect(runtime.reply(input(model, "external"))).resolves.toMatchObject({ kind: "finished", text: "Ok." });

    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0]).toMatchObject({
      path: "/v1/responses",
      authorization: "Bearer commercial-test-key",
      body: { model },
    });
  },
);

// fails if: another workspace's OAuth or a missing provider credential intercepts a commercial request
it.each([
  { workspaceId: "external", workspaceIds: ["internal"], codex: "unreadable-subscription-canary" },
  { workspaceId: undefined, workspaceIds: ["internal"], codex: "unreadable-subscription-canary" },
  { workspaceId: "internal", workspaceIds: ["internal"], codex: undefined },
])("Luna uses the key when OAuth is unavailable to $workspaceId", async ({ workspaceId, workspaceIds, codex }) => {
  const runtime = createPiAgentRuntime({
    apiKey: "commercial-test-key",
    baseUrl: await fake.start(),
    subscriptions: { directory: "/unused", workspaceIds, codex },
  });
  fake.willAnswer({ kind: "reply", text: "Ok.", usage: { input: 10, output: 2 } });

  await expect(runtime.reply(input("gpt-6-luna", workspaceId))).resolves.toMatchObject({ kind: "finished" });

  expect(fake.requests).toHaveLength(1);
  expect(fake.requests[0]).toMatchObject({
    path: "/v1/responses",
    authorization: "Bearer commercial-test-key",
    body: { model: "gpt-6-luna" },
  });
});

// fails if: a workspace's configured subscription loses priority or leaks to a second workspace using the same id
it("Luna uses OAuth internally and the commercial key in another workspace", async () => {
  const runtime = createPiAgentRuntime({
    apiKey: "commercial-test-key",
    baseUrl: await fake.start(),
    subscriptions,
  });
  fake.willAnswer(
    { kind: "reply", text: "Ok.", usage: { input: 10, output: 2 } },
    { kind: "reply", text: "Ok.", usage: { input: 10, output: 2 } },
  );

  await expect(runtime.reply(input("gpt-6-luna", "internal"))).resolves.toMatchObject({ kind: "finished" });
  await expect(runtime.reply(input("gpt-6-luna", "external"))).resolves.toMatchObject({ kind: "finished" });

  expect(fake.requests).toHaveLength(2);
  expect(fake.requests[0]).toMatchObject({
    path: "/v1/codex/responses",
    authorization: `Bearer ${access}`,
    body: { model: "gpt-6-luna" },
  });
  expect(fake.requests[1]).toMatchObject({
    path: "/v1/responses",
    authorization: "Bearer commercial-test-key",
    body: { model: "gpt-6-luna" },
  });
  expect(runtime.contextWindow("gpt-6-luna")).toBe(272_000);
  expect(runtime.readsImages("gpt-6-luna")).toBe(true);
  const commercial = createPiAgentRuntime({ apiKey: "commercial-test-key" });
  expect(commercial.contextWindow("gpt-6-luna")).toBe(272_000);
  expect(commercial.readsImages("gpt-6-luna")).toBe(true);
});

// fails if: a failed configured subscription falls back to the commercial key or retries the refused request
it("a refused Luna subscription never falls back to the commercial key", async () => {
  const runtime = createPiAgentRuntime({
    apiKey: "commercial-test-key",
    baseUrl: await fake.start(),
    subscriptions,
  });
  fake.willAnswer({ kind: "status", status: 401 });

  await expect(runtime.reply(input("gpt-6-luna", "internal"))).rejects.toMatchObject({ status: 401, retryable: false });

  expect(fake.requests).toHaveLength(1);
  expect(fake.requests[0]).toMatchObject({
    path: "/v1/codex/responses",
    authorization: `Bearer ${access}`,
    body: { model: "gpt-6-luna" },
  });
});
