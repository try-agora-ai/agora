import { expect, it } from "vitest";
import type { ModelProvider } from "../../ports/model-provider.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeModelProvider } from "../../testing/fakes/model-provider.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { findAgentVersion, insertAgent } from "./agents.repo.ts";
import { createAgent } from "./create-agent.ts";
import { editAgent } from "./edit-agent.ts";
import { getAgent } from "./get-agent.ts";
import { getModelSettings } from "./model-settings.ts";
import { listAllowedModels } from "./models.ts";

// #1292: a workspace whose subscription covers a model the API key also offers chooses the way, per agent; an agent
// written before #1292 keeps the way it ran on.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const atlas = { name: "Atlas", description: "Summarizes the Room", instructions: "Be brief." };

/** The subscription's models, only for the workspaces it is configured for, as `createSubscriptionModels` lists them. */
const subscriptionFor = (workspaceIds: string[]): ModelProvider => ({
  async listModels(auth) {
    return auth && workspaceIds.includes(auth.workspaceId)
      ? [{ id: "gpt-6-luna", name: "GPT-6 Luna (subscription)", provider: "openai-codex", access: "subscription" }]
      : [];
  },
});

async function setUp(apiModels = [{ id: "gpt-6-luna", name: "GPT-6 Luna", provider: "openai" }]) {
  const subscribed: string[] = [];
  const deps = makeTestDeps({
    modelProviders: [new FakeModelProvider(apiModels), subscriptionFor(subscribed)],
  });
  const owner = await ownerOfNewWorkspace(deps, ada, "Acme");
  const outsider = await ownerOfNewWorkspace(deps, linus, "Globex");
  subscribed.push(owner.auth.workspaceId);
  return { deps, owner, outsider };
}

/** An agent as #1292 found it: its version has the model and no way to it. */
async function agentFromBefore(deps: ReturnType<typeof makeTestDeps>, auth: Parameters<typeof insertAgent>[1]) {
  const agentId = crypto.randomUUID();
  await deps.db.transaction((tx) =>
    insertAgent(tx, auth, {
      agentId,
      versionId: crypto.randomUUID(),
      fields: { ...atlas, model: "gpt-6-luna" },
      now: deps.clock.now(),
    }),
  );
  return agentId;
}

// fails if: the workspace with the subscription is offered Luna one way only, its default is the subscription's, or
// a workspace without it sees the subscription's
it("a workspace with the subscription is offered Luna both ways, by API key by default; one without, only by API key", async () => {
  const { deps, owner, outsider } = await setUp();

  expect(await listAllowedModels(deps, owner.auth)).toEqual({
    models: [
      { id: "gpt-6-luna", name: "GPT-6 Luna", provider: "openai" },
      { id: "subscription:gpt-6-luna", name: "GPT-6 Luna (subscription)", provider: "openai-codex" },
    ],
    defaultModelId: "gpt-6-luna",
  });
  expect(await listAllowedModels(deps, outsider.auth)).toEqual({
    models: [{ id: "gpt-6-luna", name: "GPT-6 Luna", provider: "openai" }],
    defaultModelId: "gpt-6-luna",
  });
});

// fails if: the way chosen is not kept on the version, or the agent shows another one than it runs on
it.each([
  ["gpt-6-luna", "api", "GPT-6 Luna"],
  ["subscription:gpt-6-luna", "subscription", "GPT-6 Luna (subscription)"],
])("an agent created with %s keeps the access %s", async (choice, access, name) => {
  const { deps, owner } = await setUp();

  const created = await createAgent(deps, owner.auth, { ...atlas, model: choice });

  if (!created.ok) throw new Error(created.error.code);
  expect(created.value.model).toEqual({ id: choice, name });
  const version = await findAgentVersion(deps.db, owner.auth, created.value.id, 1);
  expect(version && [version.model, version.modelAccess]).toEqual(["gpt-6-luna", access]);
});

// fails if: a workspace without the subscription can choose it
it("a workspace without the subscription cannot choose the subscription's Luna", async () => {
  const { deps, outsider } = await setUp();

  const created = await createAgent(deps, outsider.auth, { ...atlas, model: "subscription:gpt-6-luna" });

  expect(created).toEqual({ ok: false, error: { code: "model_not_supported" } });
});

// fails if: an agent from before #1292 shows as the API key's where the subscription runs it, or saving it unchanged
// writes a version
it("an agent from before #1292 shows the subscription it runs on, and saving it unchanged writes nothing", async () => {
  const { deps, owner } = await setUp();
  const agentId = await agentFromBefore(deps, owner.auth);

  const shown = await getAgent(deps, owner.auth, agentId);
  const saved = await editAgent(deps, owner.auth, agentId, { ...atlas, model: "subscription:gpt-6-luna" });

  expect(shown.ok && shown.value.model).toEqual({ id: "subscription:gpt-6-luna", name: "GPT-6 Luna (subscription)" });
  expect(saved.ok && saved.value.version).toBe(1);
});

// fails if: an agent from before #1292 in a workspace without the subscription shows as the subscription's
it("an agent from before #1292 in a workspace without the subscription shows the API key's", async () => {
  const { deps, outsider } = await setUp();
  const agentId = await agentFromBefore(deps, outsider.auth);

  const shown = await getAgent(deps, outsider.auth, agentId);

  expect(shown.ok && shown.value.model).toEqual({ id: "gpt-6-luna", name: "GPT-6 Luna" });
});

// fails if: moving an agent to the API key's Luna is not a change, or the new version still runs on the subscription
it("an agent from before #1292 moved to the API key's Luna gets a version by API key", async () => {
  const { deps, owner } = await setUp();
  const agentId = await agentFromBefore(deps, owner.auth);

  const saved = await editAgent(deps, owner.auth, agentId, { ...atlas, model: "gpt-6-luna" });

  expect(saved.ok && [saved.value.version, saved.value.model.id]).toEqual([2, "gpt-6-luna"]);
  const version = await findAgentVersion(deps.db, owner.auth, agentId, 2);
  expect(version?.modelAccess).toBe("api");
});

// fails if: Manage hides the API key's Luna in a workspace with the subscription, or its automatic default is the
// subscription's while the API key offers Luna (founder's decision of 2026-11-23)
it("Manage shows Luna under OpenAI and under the subscription, and Automatic is the API key's Luna", async () => {
  const { deps, owner } = await setUp();

  const settings = await getModelSettings(deps, owner.auth);

  expect(settings).toEqual({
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
        {
          id: "openai-codex",
          name: "OpenAI (subscription)",
          enabled: true,
          status: "ready",
          models: [{ id: "subscription:gpt-6-luna", name: "GPT-6 Luna (subscription)", enabled: true }],
        },
      ],
      defaultModelId: "gpt-6-luna",
      defaultModelChosen: false,
    },
  });
});

// fails if: without the API key's Luna, a new agent does not fall back to the subscription's Luna
it("Automatic falls back to the subscription's Luna only when the API key does not offer Luna", async () => {
  const { deps, owner } = await setUp([{ id: "gpt-6-sol", name: "GPT-6 Sol", provider: "openai" }]);

  const settings = await getModelSettings(deps, owner.auth);

  expect(settings.ok && [settings.value.defaultModelId, settings.value.defaultModelChosen]).toEqual([
    "subscription:gpt-6-luna",
    false,
  ]);
});
