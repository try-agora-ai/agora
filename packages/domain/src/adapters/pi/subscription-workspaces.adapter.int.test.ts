import { createServer } from "node:http";
import { expect, it } from "vitest";
import { createAgent, editAgent } from "../../modules/agents/index.ts";
import { getModelSettings } from "../../modules/agents/model-settings.ts";
import { listSupportedModels } from "../../modules/agents/models.ts";
import { generateRunReply, queueRuns } from "../../modules/runs/index.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeModelProvider } from "../../testing/fakes/model-provider.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { createOpenAiModels } from "../openai/openai-models.ts";
import { createPiAgentRuntime } from "./pi-agent-runtime.ts";
import { createSubscriptionModels } from "./subscription-models.ts";

// fails if: catalog or run generation drops the workspace, allowing a forced model to use the global subscription
it("a forced model can call the provider only from the internal workspace", async () => {
  const deps = makeTestDeps({
    modelProviders: [
      new FakeModelProvider([
        { id: "claude-sonnet-4-6", name: "Claude", provider: "anthropic", access: "subscription" },
      ]),
    ],
  });
  const first = await roomWithAgent(deps, { subject: "first", email: "first@test.dev", name: "First" }, undefined, {
    model: "subscription:claude-sonnet-4-6",
  });
  const second = await roomWithAgent(deps, { subject: "second", email: "second@test.dev", name: "Second" }, undefined, {
    model: "subscription:claude-sonnet-4-6",
  });
  deps.oauth.restore();
  let calls = 0;
  const server = createServer((_req, res) => {
    calls++;
    res.writeHead(401, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { type: "authentication_error", message: "canary" } }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No fake address");
  const subscriptions = {
    directory: "/unused",
    workspaceIds: [first.owner.workspaceId],
    anthropic: JSON.stringify({
      type: "oauth",
      access: "sk-ant-oat01-canary",
      refresh: "canary",
      expires: 4102444800000,
    }),
  };
  const scoped = {
    ...deps,
    modelProviders: createSubscriptionModels({ providers: ["anthropic"], workspaceIds: subscriptions.workspaceIds }),
    agentRuntime: createPiAgentRuntime({
      apiKey: "unused",
      baseUrl: `http://127.0.0.1:${address.port}`,
      subscriptions,
    }),
  };
  try {
    expect((await listSupportedModels(scoped, first.owner)).map((model) => model.id)).toEqual([
      "subscription:claude-sonnet-4-6",
    ]);
    expect(await listSupportedModels(scoped, second.owner)).toEqual([]);
    const fields = {
      name: "Subscription",
      description: "",
      instructions: "Answer briefly",
      model: "subscription:claude-sonnet-4-6",
    };
    const created = await createAgent(scoped, first.owner, fields);
    expect(created).toMatchObject({ ok: true, value: { model: { name: "Claude Sonnet 4.6 (subscription)" } } });
    if (!created.ok) throw new Error("No subscription agent");
    expect(await editAgent(scoped, first.owner, created.value.id, { ...fields, description: "Edited" })).toMatchObject({
      ok: true,
      value: { version: 2, model: { name: "Claude Sonnet 4.6 (subscription)" } },
    });
    expect(await createAgent(scoped, second.owner, fields)).toEqual({
      ok: false,
      error: { code: "model_not_supported" },
    });
    for (const [scenario, failure] of [
      [first, { status: 401, retryable: false }],
      [second, { message: "The model is unavailable", retryable: false, unavailable: true }],
    ] as const) {
      const [run] = await queueRuns(deps, scenario.owner, {
        roomId: scenario.roomId,
        triggerSeq: scenario.requestSeq,
        agentIds: [scenario.agentId],
      });
      await expect(
        generateRunReply(scoped, scenario.owner, {
          runId: run?.runId ?? "",
          contextTokens: 1000,
          signal: new AbortController().signal,
          searchTopK: { fallback: 8, byModel: {} },
          runWait: { pollMs: 2000, maxMs: 600000 },
          limits: { maxSteps: 64, maxActiveMs: 1800000, maxCostMicroUsd: 5000000 },
          spent: { steps: 0, activeMs: 0, costMicroUsd: 0 },
          unknownUsageCalls: 0,
          onSpent: () => undefined,
          onProgress: () => undefined,
        }),
      ).rejects.toMatchObject(failure);
    }
    expect(calls).toBe(1);
    expect(JSON.stringify(deps.logger.lines)).not.toContain("canary");
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

// fails if: Manage Models shows the subscription to an external workspace, or internally hides one of Luna's two ways
// (#1292), each with its own switch
it("Manage Models shows commercial Luna externally, and both commercial and subscription Luna in its workspace", async () => {
  const deps = makeTestDeps();
  const internal = await ownerOfNewWorkspace(deps, {
    subject: "internal",
    email: "internal@test.dev",
    name: "Internal",
  });
  const external = await ownerOfNewWorkspace(deps, {
    subject: "external",
    email: "external@test.dev",
    name: "External",
  });
  const scoped = {
    ...deps,
    modelProviders: [
      createOpenAiModels(["gpt-6-luna"]),
      ...createSubscriptionModels({ providers: ["openai-codex"], workspaceIds: [internal.auth.workspaceId] }),
    ],
  };

  expect(await getModelSettings(scoped, external.auth)).toEqual({
    ok: true,
    value: {
      providers: [
        {
          id: "openai",
          name: "OpenAI",
          enabled: true,
          status: "ready",
          models: [{ id: "gpt-6-luna", name: "GPT-6 Luna", enabled: true }],
        },
      ],
      defaultModelId: "gpt-6-luna",
      defaultModelChosen: false,
    },
  });
  const settings = await getModelSettings(scoped, internal.auth);
  expect(
    settings.ok &&
      settings.value.providers.map((provider) => ({
        id: provider.id,
        models: provider.models.filter((model) => model.id.endsWith("gpt-6-luna")),
      })),
  ).toEqual([
    { id: "openai", models: [{ id: "gpt-6-luna", name: "GPT-6 Luna", enabled: true }] },
    {
      id: "openai-codex",
      models: [{ id: "subscription:gpt-6-luna", name: "GPT-6 Luna (subscription)", enabled: true }],
    },
  ]);
});
