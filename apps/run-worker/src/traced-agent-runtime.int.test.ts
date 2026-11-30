import type { AgentRuntime } from "@agora/domain";
import { FakeAgentRuntime } from "@agora/domain/testing";
import { shutdownTelemetry, startTelemetry } from "@agora/telemetry";
import { forgetTelemetry, startOtlpReceiver } from "@agora/telemetry/testing";
import { recordMetricsInMemory } from "@agora/telemetry/testing/metrics";
import { expect, it, vi } from "vitest";
import { createAgentRuntime } from "./agent-runtime.ts";
import { loadConfig } from "./config.ts";
import { tracedAgentRuntime } from "./traced-agent-runtime.ts";

// fails if: the worker's wrapper omits or misidentifies billing/provider on actual exported model spans
it("traces API and both configured subscription providers without credentials in spans", async () => {
  const receiver = await startOtlpReceiver();
  vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", receiver.endpoint);
  startTelemetry({ serviceName: "subscription-test" });
  const input = {
    workspaceId: "internal",
    systemPrompt: "secret-canary",
    messages: [],
    signal: new AbortController().signal,
    afterModelCall: () => true,
    mayCallModelAgain: () => true,
    onProgress: () => undefined,
  };
  try {
    // #1292: a model the subscription covers is billed by API key when the agent chose the API key.
    for (const [model, modelAccess] of [
      ["gpt-4.1", undefined],
      ["gpt-5.3-codex", undefined],
      ["claude-sonnet-4-6", undefined],
      ["gpt-6-luna", "api"],
      ["gpt-6-luna", "subscription"],
    ] as const) {
      const runtime = tracedAgentRuntime(new FakeAgentRuntime().willReply("token-canary"), {
        workspaceIds: ["internal"],
        codex: "credential-canary",
        anthropic: "credential-canary",
      });
      await runtime.reply({ ...input, model, modelAccess });
    }
    const runtime = createAgentRuntime(
      loadConfig({
        API_DATABASE_URL: "unused",
        REDIS_URL: "unused",
        OPENAI_API_KEY: "unused",
        SIGN_UP: "invite",
        CODEX_OAUTH_CREDENTIAL: "bad-canary",
        SUBSCRIPTION_WORKSPACE_IDS: "internal",
        SUBSCRIPTION_CREDENTIALS_DIR: "/unused",
      }),
    );
    await expect(runtime.reply({ ...input, model: "gpt-5.3-codex", workspaceId: "internal" })).rejects.toMatchObject({
      retryable: false,
      unavailable: false,
    });
    await shutdownTelemetry(3000);
    forgetTelemetry();
    expect(
      receiver.spans.map(({ attributes }) => ({
        provider: attributes["gen_ai.provider.name"],
        billing: attributes["agora.run.billing"],
        price: attributes["agora.price.version"],
      })),
    ).toEqual([
      { provider: "openai", billing: "api", price: "2026-11-24" },
      { provider: "openai-codex", billing: "subscription", price: "2026-11-24" },
      { provider: "anthropic", billing: "subscription", price: "2026-11-24" },
      { provider: "openai", billing: "api", price: "2026-11-24" },
      // #1313 (review): the reply that failed still says which table priced what the run had spent.
      { provider: "openai-codex", billing: "subscription", price: "2026-11-24" },
    ]);
    expect(JSON.stringify(receiver.spans)).not.toContain("canary");
  } finally {
    vi.unstubAllEnvs();
    await receiver.close();
  }
});

// fails if: a reply that sent a cut conversation is not counted by its model, a whole one is, or the wrapper loses the
// model's window, so every run falls back to the default budget (#984)
it("counts the replies that sent a cut conversation, by model, and keeps the model's window", async () => {
  const counted = recordMetricsInMemory();
  const fake = new FakeAgentRuntime().withWindows({ "gpt-5": 400_000 });
  const runtime = tracedAgentRuntime(fake.willReply("One.").willReply("Two.").willReply("Three."));
  const input = {
    systemPrompt: "secret-canary",
    messages: [],
    model: "gpt-5",
    signal: new AbortController().signal,
    afterModelCall: () => true,
    mayCallModelAgain: () => true,
    onProgress: () => undefined,
  };

  await runtime.reply({ ...input, contextCut: true });
  await runtime.reply({ ...input, contextCut: false });
  await runtime.reply(input);

  expect((await counted("agora.run.context.cut")).flatMap((metric) => metric.points)).toEqual([
    { attributes: { "gen_ai.request.model": "gpt-5" }, value: 1 },
  ]);
  expect([runtime.contextWindow("gpt-5"), runtime.contextWindow("unknown")]).toEqual([400_000, undefined]);
});

// fails if: a pause is measured, the resume is measured without what was loaded before the pause, or
// a Run without deferred tools enters the distribution (#1403, ADR-0167)
it("measures once per generation that ends without a pause, adding what was loaded before the pause, by model", async () => {
  const counted = recordMetricsInMemory();
  const usage = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
    costUsd: 0,
  };
  // As the pi adapter tells it: the first reply loads one tool and pauses; the resume loads two more, step by step.
  const loading: AgentRuntime = {
    readsImages: () => false,
    contextWindow: () => undefined,
    reply: async (input) => {
      if (input.resume === undefined) {
        input.onToolsLoaded?.(1);
        return { kind: "paused", usage, transcript: { messages: [], pausedCallId: "c1", loaded: ["a"] } };
      }
      input.onToolsLoaded?.(2);
      input.onToolsLoaded?.(0);
      return { kind: "finished", text: "Done.", usage };
    },
  };
  const runtime = tracedAgentRuntime(loading);
  const operation = {
    name: "linear_acme__list_issues",
    description: "List issues.",
    inputSchema: { type: "object" },
    deferred: true as const,
    execute: async () => ({ content: "", resultCount: 0 }),
  };
  const input = {
    systemPrompt: "secret-canary",
    messages: [],
    model: "gpt-6-luna",
    signal: new AbortController().signal,
    afterModelCall: () => true,
    mayCallModelAgain: () => true,
    onProgress: () => undefined,
  };

  const paused = await runtime.reply({ ...input, tools: [operation] });
  if (paused.kind !== "paused") throw new Error("the first reply did not pause");
  await runtime.reply({ ...input, tools: [operation], resume: { transcript: paused.transcript, result: "Done." } });
  await runtime.reply({ ...input, tools: [{ ...operation, deferred: undefined }] });

  const points = (await counted("agora.run.tools.loaded.count")).flatMap((metric) => metric.points);
  expect(points).toMatchObject([{ attributes: { "gen_ai.request.model": "gpt-6-luna" }, value: { count: 1, sum: 3 } }]);
});

// fails if: a run's cached input or oversized prompt bands are lost, or prompt/reply text reaches exported telemetry
it("exports cached input and the four prompt band sizes without any prompt content", async () => {
  const receiver = await startOtlpReceiver();
  vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", receiver.endpoint);
  startTelemetry({ serviceName: "prompt-bands-test" });
  try {
    const runtime = tracedAgentRuntime(new FakeAgentRuntime().willReply("reply-canary", { cacheReadTokens: 1234 }));
    const given = {
      model: "gpt-6-luna",
      systemPrompt: "instructions-canary",
      messages: ["conversation-canary"],
      contextSuffix: "suffix-canary",
      contextBandTokens: { fixed: 9000, snapshot: 0, conversation: 1200, dynamic: 6100 },
      signal: new AbortController().signal,
      afterModelCall: () => true,
      mayCallModelAgain: () => true,
      onProgress: () => undefined,
    };
    await runtime.reply(given);
    await shutdownTelemetry(3000);
    forgetTelemetry();
    expect(receiver.spans[0]?.attributes).toMatchObject({
      "gen_ai.usage.cache_read.input_tokens": 1234,
      "agora.run.context.fixed.tokens": 9000,
      "agora.run.context.snapshot.tokens": 0,
      "agora.run.context.conversation.tokens": 1200,
      "agora.run.context.dynamic.tokens": 6100,
    });
    expect(JSON.stringify(receiver.spans)).not.toContain("canary");
  } finally {
    vi.unstubAllEnvs();
    await receiver.close();
  }
});

// fails if: a model of another provider through the LLM gateway is traced as OpenAI's, or the span does not say how
// the call reached its provider (#1225, ADR-0141)
it("traces each call with its model's provider and whether it went through the gateway", async () => {
  const receiver = await startOtlpReceiver();
  vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", receiver.endpoint);
  startTelemetry({ serviceName: "gateway-route-test" });
  const input = {
    workspaceId: "w1",
    systemPrompt: "secret-canary",
    messages: [],
    signal: new AbortController().signal,
    afterModelCall: () => true,
    mayCallModelAgain: () => true,
    onProgress: () => undefined,
  };
  try {
    const through = tracedAgentRuntime(new FakeAgentRuntime().willReply("a").willReply("b").willReply("c"), undefined, {
      gateway: true,
    });
    for (const model of ["claude-opus-5-5", "deepseek-flash", "gpt-5-mini"]) await through.reply({ ...input, model });
    await tracedAgentRuntime(new FakeAgentRuntime().willReply("d")).reply({ ...input, model: "gpt-6-luna" });
    await shutdownTelemetry(3000);
    forgetTelemetry();
    expect(
      receiver.spans.map(({ attributes }) => [attributes["gen_ai.provider.name"], attributes["agora.model.route"]]),
    ).toEqual([
      ["anthropic", "gateway"],
      ["deepseek", "gateway"],
      ["openai", "direct"],
      ["openai", "direct"],
    ]);
  } finally {
    vi.unstubAllEnvs();
    await receiver.close();
  }
});
