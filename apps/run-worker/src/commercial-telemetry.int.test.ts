import { createPiAgentRuntime } from "@agora/domain";
import { FakeOpenAiResponses } from "@agora/domain/testing";
import { shutdownTelemetry, startTelemetry } from "@agora/telemetry";
import { forgetTelemetry, startOtlpReceiver } from "@agora/telemetry/testing";
import { expect, it, vi } from "vitest";
import { tracedAgentRuntime } from "./traced-agent-runtime.ts";

const access = `a.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "test" } })).toString("base64url")}.b`;
const subscriptions = {
  directory: "/unused",
  workspaceIds: ["internal"],
  codex: JSON.stringify({ type: "oauth", access, refresh: "subscription-canary", expires: 4102444800000 }),
};
const input = (model: string, workspaceId?: string) => ({
  model,
  workspaceId,
  systemPrompt: "prompt-canary",
  messages: ["message-canary"],
  signal: new AbortController().signal,
  afterModelCall: () => true,
  mayCallModelAgain: () => true,
  onProgress: () => undefined,
});

// fails if: a commercial call to a subscription-listed id is exported as subscription usage
it("traces all five commercial models as OpenAI API calls", async () => {
  const receiver = await startOtlpReceiver();
  const fake = new FakeOpenAiResponses();
  vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", receiver.endpoint);
  startTelemetry({ serviceName: "commercial-telemetry-test" });
  try {
    const runtime = tracedAgentRuntime(
      createPiAgentRuntime({ apiKey: "commercial-canary", baseUrl: await fake.start() }),
    );
    for (const model of ["gpt-6-luna", "gpt-6-sol", "gpt-6-astra", "gpt-6.1-sol", "gpt-5.6-luna"]) {
      fake.willAnswer({ kind: "reply", text: "reply-canary", usage: { input: 10, output: 2 } });
      await expect(runtime.reply(input(model, "external"))).resolves.toMatchObject({ kind: "finished" });
      expect(fake.requests.at(-1)).toMatchObject({
        path: "/v1/responses",
        authorization: "Bearer commercial-canary",
        body: { model },
      });
    }
    expect(fake.requests).toHaveLength(5);
    await shutdownTelemetry(3000);
    expect(
      receiver.spans.map(({ attributes }) => ({
        model: attributes["gen_ai.request.model"],
        provider: attributes["gen_ai.provider.name"],
        billing: attributes["agora.run.billing"],
      })),
    ).toEqual([
      { model: "gpt-6-luna", provider: "openai", billing: "api" },
      { model: "gpt-6-sol", provider: "openai", billing: "api" },
      { model: "gpt-6-astra", provider: "openai", billing: "api" },
      { model: "gpt-6.1-sol", provider: "openai", billing: "api" },
      { model: "gpt-5.6-luna", provider: "openai", billing: "api" },
    ]);
    expect(JSON.stringify(receiver.spans)).not.toContain("canary");
    expect(JSON.stringify(receiver.logs)).not.toContain("canary");
    expect(receiver.raw.some(({ body }) => body.includes("commercial-canary"))).toBe(false);
  } finally {
    await shutdownTelemetry(3000);
    forgetTelemetry();
    vi.unstubAllEnvs();
    await fake.stop();
    await receiver.close();
  }
});

// fails if: telemetry borrows another workspace's subscription or labels API calls by model id alone
it("traces the same model by its workspace subscription and keeps refused subscriptions on that billing", async () => {
  const receiver = await startOtlpReceiver();
  const fake = new FakeOpenAiResponses();
  vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", receiver.endpoint);
  startTelemetry({ serviceName: "workspace-billing-test" });
  try {
    const options = { apiKey: "commercial-canary", baseUrl: await fake.start(), subscriptions };
    const runtime = tracedAgentRuntime(createPiAgentRuntime(options), subscriptions);
    for (const workspaceId of ["internal", "external", undefined]) {
      fake.willAnswer({ kind: "reply", text: "Ok.", usage: { input: 10, output: 2 } });
      await expect(runtime.reply(input("gpt-6-luna", workspaceId))).resolves.toMatchObject({ kind: "finished" });
    }
    const missingCodex = { ...subscriptions, codex: undefined, anthropic: "unreadable-canary" };
    const commercial = tracedAgentRuntime(
      createPiAgentRuntime({ ...options, subscriptions: missingCodex }),
      missingCodex,
    );
    fake.willAnswer({ kind: "reply", text: "Ok.", usage: { input: 10, output: 2 } });
    await expect(commercial.reply(input("gpt-6-luna", "internal"))).resolves.toMatchObject({ kind: "finished" });
    fake.willAnswer({ kind: "status", status: 401 });
    await expect(runtime.reply(input("gpt-6-luna", "internal"))).rejects.toMatchObject({
      status: 401,
      retryable: false,
    });
    expect(fake.requests.map(({ path, authorization }) => ({ path, authorization }))).toEqual([
      { path: "/v1/codex/responses", authorization: `Bearer ${access}` },
      { path: "/v1/responses", authorization: "Bearer commercial-canary" },
      { path: "/v1/responses", authorization: "Bearer commercial-canary" },
      { path: "/v1/responses", authorization: "Bearer commercial-canary" },
      { path: "/v1/codex/responses", authorization: `Bearer ${access}` },
    ]);
    await shutdownTelemetry(3000);
    expect(
      receiver.spans.map(({ attributes }) => ({
        provider: attributes["gen_ai.provider.name"],
        billing: attributes["agora.run.billing"],
      })),
    ).toEqual([
      { provider: "openai-codex", billing: "subscription" },
      { provider: "openai", billing: "api" },
      { provider: "openai", billing: "api" },
      { provider: "openai", billing: "api" },
      { provider: "openai-codex", billing: "subscription" },
    ]);
    expect(JSON.stringify(receiver.spans)).not.toContain("canary");
    expect(JSON.stringify(receiver.logs)).not.toContain("canary");
    expect(receiver.raw.some(({ body }) => body.includes(access) || body.includes("commercial-canary"))).toBe(false);
  } finally {
    await shutdownTelemetry(3000);
    forgetTelemetry();
    vi.unstubAllEnvs();
    await fake.stop();
    await receiver.close();
  }
});
