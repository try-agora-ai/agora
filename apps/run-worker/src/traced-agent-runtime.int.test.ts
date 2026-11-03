import { FakeAgentRuntime } from "@agora/domain/testing";
import { shutdownTelemetry, startTelemetry } from "@agora/telemetry";
import { forgetTelemetry, startOtlpReceiver } from "@agora/telemetry/testing";
import { expect, it, vi } from "vitest";
import { createAgentRuntime } from "./agent-runtime.ts";
import { loadConfig } from "./config.ts";
import { tracedAgentRuntime } from "./traced-agent-runtime.ts";

// fails if: the worker's wrapper omits or misidentifies billing/provider on actual exported model spans
it("traces API and both subscription providers without credentials", async () => {
  const receiver = await startOtlpReceiver();
  vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", receiver.endpoint);
  startTelemetry({ serviceName: "subscription-test" });
  const input = {
    systemPrompt: "secret-canary",
    messages: [],
    signal: new AbortController().signal,
    afterModelCall: () => true,
    mayCallModelAgain: () => true,
    onProgress: () => undefined,
  };
  try {
    for (const model of ["gpt-4.1", "gpt-5.3-codex", "claude-sonnet-4-6"]) {
      const runtime = tracedAgentRuntime(new FakeAgentRuntime().willReply("token-canary"));
      await runtime.reply({ ...input, model });
    }
    const runtime = createAgentRuntime(
      loadConfig({
        API_DATABASE_URL: "unused",
        REDIS_URL: "unused",
        OPENAI_API_KEY: "unused",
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
      })),
    ).toEqual([
      { provider: "openai", billing: "api" },
      { provider: "openai-codex", billing: "subscription" },
      { provider: "anthropic", billing: "subscription" },
    ]);
    expect(JSON.stringify(receiver.spans)).not.toContain("canary");
  } finally {
    vi.unstubAllEnvs();
    await receiver.close();
  }
});
