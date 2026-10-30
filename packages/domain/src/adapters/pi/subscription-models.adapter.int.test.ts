import { expect, it } from "vitest";
import { listSupportedModels } from "../../modules/agents/models.ts";
import { createOpenAiModels } from "../openai/openai-models.ts";
import { createSubscriptionModels } from "./subscription-models.ts";

// fails if: a configured subscription is hidden inside, or offered outside, the internal workspace
it("lists subscription models only inside the configured workspace", async () => {
  const deps = {
    modelProviders: [
      createOpenAiModels(),
      ...createSubscriptionModels({ codex: "configured", anthropic: "configured", workspaceIds: ["internal"] }),
    ],
  };

  expect((await listSupportedModels(deps, { workspaceId: "internal" })).map((model) => model.id)).toEqual([
    "gpt-5",
    "gpt-5-mini",
    "gpt-4.1",
    "gpt-5.3-codex-spark",
    "claude-sonnet-4-6",
  ]);
  expect((await listSupportedModels(deps, { workspaceId: "external" })).map((model) => model.id)).toEqual([
    "gpt-5",
    "gpt-5-mini",
    "gpt-4.1",
  ]);
  expect(createSubscriptionModels({ workspaceIds: ["internal"] })).toEqual([]);
});
