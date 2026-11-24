import { expect, it } from "vitest";
import { listSupportedModels } from "../../modules/agents/models.ts";
import { createOpenAiModels } from "../openai/openai-models.ts";
import { createSubscriptionModels } from "./subscription-models.ts";

// fails if: a configured subscription is hidden inside, or offered outside, the internal workspace
it("lists subscription models only inside the configured workspace", async () => {
  const deps = {
    modelProviders: [
      createOpenAiModels(),
      ...createSubscriptionModels({ providers: ["openai-codex", "anthropic"], workspaceIds: ["internal"] }),
    ],
  };

  // #1292: the API key's models first, then the subscription's, each named `subscription:<id>`.
  expect((await listSupportedModels(deps, { workspaceId: "internal" })).slice(7)).toEqual([
    { id: "subscription:gpt-6.1-sol", name: "GPT-6.1 Sol (subscription)", provider: "openai-codex" },
    { id: "subscription:gpt-6-sol", name: "GPT-6 Sol (subscription)", provider: "openai-codex" },
    { id: "subscription:gpt-6-luna", name: "GPT-6 Luna (subscription)", provider: "openai-codex" },
    { id: "subscription:gpt-6-astra", name: "GPT-6 Astra (subscription)", provider: "openai-codex" },
    { id: "subscription:gpt-5.6-sol", name: "GPT-5.6 Sol (subscription)", provider: "openai-codex" },
    { id: "subscription:gpt-5.6-luna", name: "GPT-5.6 Luna (subscription)", provider: "openai-codex" },
    { id: "subscription:gpt-5.6-terra", name: "GPT-5.6 Terra (subscription)", provider: "openai-codex" },
    { id: "subscription:gpt-5.5", name: "GPT-5.5 (subscription)", provider: "openai-codex" },
    { id: "subscription:gpt-5.3-codex", name: "GPT-5.3 Codex (subscription)", provider: "openai-codex" },
    { id: "subscription:claude-sonnet-4-6", name: "Claude Sonnet 4.6 (subscription)", provider: "anthropic" },
  ]);
  expect((await listSupportedModels(deps, { workspaceId: "external" })).map((model) => model.id)).toEqual([
    "gpt-6.2-astra",
    "gpt-6.2-sol",
    "gpt-6.1-terra",
    "gpt-6.1-sol",
    "gpt-6-astra",
    "gpt-6-sol",
    "gpt-6-luna",
  ]);
  expect(createSubscriptionModels()).toEqual([]);
});

// fails if: commercial Luna is absent or marked as subscription outside its workspace, or inside it is offered only
// one way (#1292)
it("Luna is commercial outside, and both commercial and a subscription inside the configured workspace", async () => {
  const deps = {
    modelProviders: [
      createOpenAiModels(["gpt-6-luna"]),
      ...createSubscriptionModels({ providers: ["openai-codex"], workspaceIds: ["internal"] }),
    ],
  };

  expect(await listSupportedModels(deps, { workspaceId: "external" })).toEqual([
    { id: "gpt-6-luna", name: "GPT-6 Luna", provider: "openai" },
  ]);
  expect(
    (await listSupportedModels(deps, { workspaceId: "internal" })).filter((model) => model.id.endsWith("gpt-6-luna")),
  ).toEqual([
    { id: "gpt-6-luna", name: "GPT-6 Luna", provider: "openai" },
    { id: "subscription:gpt-6-luna", name: "GPT-6 Luna (subscription)", provider: "openai-codex" },
  ]);
});
