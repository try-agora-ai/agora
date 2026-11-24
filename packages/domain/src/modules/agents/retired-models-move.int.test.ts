import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeModelProvider } from "../../testing/fakes/model-provider.ts";
import { FakeToolServer } from "../../testing/fakes/tool-server.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { createCollection, createSkill, createTool } from "../library/index.ts";
import { findAgentVersion, insertAgent } from "./agents.repo.ts";
import { archiveAgent } from "./archive-agent.ts";
import { createAgent } from "./create-agent.ts";
import { editAgent } from "./edit-agent.ts";
import { getAgent } from "./get-agent.ts";
import { listAgents } from "./list-agents.ts";
import { getModelSettings, saveModelSettings } from "./model-settings.ts";
import { insertConnectingSubscription } from "./model-subscription.repo.ts";

// #1309: migration 0099 moves every agent whose current version runs by the API key on a model retired in #1225 to
// GPT-6 Luna by the API key, in a version Agora saves itself.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };
const LINEAR = "https://mcp.linear.test/mcp";
const TOKEN = "lin_api_dedicated-account";
const MIGRATION = readFileSync(new URL("../../../migrations/0099_retired_models_move.sql", import.meta.url), "utf8");

const brief = { description: "Summarizes the Room", instructions: "Be brief." };

function setUp() {
  const toolServer = new FakeToolServer();
  toolServer.serve(LINEAR, TOKEN, [
    { name: "list_issues", description: "List issues", inputSchema: { type: "object" }, readOnlyHint: true },
  ]);
  // The catalog as it was before #1309 for the tests' own writes; the migration does not read it.
  const deps = makeTestDeps({
    toolServer,
    modelProviders: [
      new FakeModelProvider([
        { id: "gpt-6-luna", name: "GPT-6 Luna", provider: "openai" },
        { id: "gpt-6-sol", name: "GPT-6 Sol", provider: "openai" },
        { id: "gpt-5", name: "GPT-5", provider: "openai" },
        { id: "gpt-5-mini", name: "GPT-5 mini", provider: "openai" },
        { id: "gpt-4.1", name: "GPT-4.1", provider: "openai" },
        { id: "gpt-5.6-luna", name: "GPT-5.6 Luna", provider: "openai" },
      ]),
    ],
  });
  return deps;
}

type TestDeps = ReturnType<typeof setUp>;

/** Runs the migration on a connection of its own and returns what it said. */
async function migrate(deps: TestDeps): Promise<string[]> {
  const client = await deps.db.$client.connect();
  const notices: string[] = [];
  client.on("notice", (notice) => notices.push(notice.message ?? ""));
  try {
    await client.query(MIGRATION);
  } finally {
    client.release();
  }
  return notices;
}

async function created(deps: TestDeps, auth: AuthContext, input: Parameters<typeof createAgent>[2]) {
  const result = await createAgent(deps, auth, input);
  if (!result.ok) throw new Error(result.error.code);
  return result.value.id;
}

/** An agent version written before #1292: the model, and no way to it. */
async function written(deps: TestDeps, auth: AuthContext, model: string, modelAccess?: "subscription") {
  const agentId = crypto.randomUUID();
  await deps.db.transaction((tx) =>
    insertAgent(tx, auth, {
      agentId,
      versionId: crypto.randomUUID(),
      fields: { name: `Agent ${agentId.slice(0, 8)}`, ...brief, model, modelAccess },
      now: deps.clock.now(),
    }),
  );
  return agentId;
}

async function shown(deps: TestDeps, auth: AuthContext, agentId: string) {
  const result = await getAgent(deps, auth, agentId);
  if (!result.ok) throw new Error(result.error.code);
  const { model, version, editedBy, editReason, reasoningLevel, instructions, archived } = result.value;
  return {
    model: model.id,
    version,
    editedBy: editedBy?.name ?? null,
    editReason,
    reasoningLevel,
    instructions,
    archived,
  };
}

// fails if: an agent on a retired model by the API key is left on it, its Tools, Skills or Collections are lost, its
// earlier versions change, an agent on an offered model is touched, a workspace is missed or counted under another, or
// running the migration again writes another version
it("moves the agents on retired models in every workspace to GPT-6 Luna, once, in a version Agora saved", async () => {
  const deps = setUp();
  const acme = await ownerOfNewWorkspace(deps, ada, "Acme");
  const globex = await ownerOfNewWorkspace(deps, linus, "Globex");
  const tool = await createTool(deps, acme.auth, {
    name: "Linear",
    serverUrl: LINEAR,
    token: TOKEN,
    accountName: "agora-bot@acme.test",
    audienceCollectionId: null,
  });
  const skill = await createSkill(deps, acme.auth, {
    name: "Triage",
    description: "Sorts issues",
    whenToUse: "Use when asked.",
    instructions: "Sort them.",
    toolIds: [],
  });
  const collection = await createCollection(deps, acme.auth, { name: "Docs", items: [], description: "" });
  if (!tool.ok || !skill.ok || !collection.ok) throw new Error("Cannot create the Library of Acme");
  const atlas = await created(deps, acme.auth, {
    name: "Atlas",
    ...brief,
    model: "gpt-5",
    reasoningLevel: "high",
    toolIds: [tool.value.id],
    skillIds: [skill.value.id],
    collectionIds: [collection.value.id],
  });
  const scout = await created(deps, acme.auth, { name: "Scout", ...brief, model: "gpt-6-sol" });
  const edited = await editAgent(deps, acme.auth, scout, { name: "Scout", ...brief, model: "gpt-4.1" });
  if (!edited.ok) throw new Error(edited.error.code);
  expect((await archiveAgent(deps, acme.auth, scout)).ok).toBe(true);
  const keeper = await created(deps, acme.auth, { name: "Keeper", ...brief, model: "gpt-6-sol" });
  const mini = await created(deps, globex.auth, { name: "Mini", ...brief, model: "gpt-5-mini" });
  const luna = await created(deps, globex.auth, { name: "Luna", ...brief, model: "gpt-5.6-luna" });
  const before = await getAgent(deps, acme.auth, atlas);

  const first = await migrate(deps);
  const second = await migrate(deps);

  expect(first.sort()).toEqual(
    [
      `agents moved off retired models: workspace=workspace_${acme.auth.workspaceId} agents=2`,
      `agents moved off retired models: workspace=workspace_${globex.auth.workspaceId} agents=2`,
    ].sort(),
  );
  expect(second).toEqual([]);
  const moved = {
    model: "gpt-6-luna",
    version: 2,
    editedBy: null,
    editReason: "model_retired",
    reasoningLevel: "low",
    instructions: "Be brief.",
    archived: false,
  };
  expect(await shown(deps, acme.auth, atlas)).toEqual({ ...moved, reasoningLevel: "high" });
  expect(await shown(deps, acme.auth, scout)).toEqual({ ...moved, version: 3, archived: true });
  expect(await shown(deps, acme.auth, keeper)).toEqual({
    ...moved,
    model: "gpt-6-sol",
    version: 1,
    editedBy: "Ada",
    editReason: null,
  });
  expect(await shown(deps, globex.auth, mini)).toEqual(moved);
  expect(await shown(deps, globex.auth, luna)).toEqual(moved);
  const after = await getAgent(deps, acme.auth, atlas);
  if (!before.ok || !after.ok) throw new Error("Atlas is gone");
  expect([after.value.tools, after.value.skills, after.value.collections]).toEqual([
    [{ id: tool.value.id, name: "Linear" }],
    [{ id: skill.value.id, name: "Triage", archived: false }],
    before.value.collections,
  ]);
  expect(after.value.collections.map(({ name }) => name)).toEqual(["Docs"]);
  // The versions the agents ran on before stay as they were written.
  expect((await findAgentVersion(deps.db, acme.auth, atlas, 1))?.model).toBe("gpt-5");
  expect((await findAgentVersion(deps.db, acme.auth, scout, 2))?.model).toBe("gpt-4.1");
  expect((await findAgentVersion(deps.db, acme.auth, scout, 2))?.createdBy).toBe(acme.auth.userId);
  // Each workspace sees its own agents only, all of them on a model of the catalog.
  const models = async (auth: AuthContext) =>
    (await listAgents(deps, auth)).agents.map(({ name, model, archived }) => [name, model.id, archived]);
  expect(await models(acme.auth)).toEqual([
    ["Atlas", "gpt-6-luna", false],
    ["Keeper", "gpt-6-sol", false],
    ["Scout", "gpt-6-luna", true],
  ]);
  expect(await models(globex.auth)).toEqual([
    ["Luna", "gpt-6-luna", false],
    ["Mini", "gpt-6-luna", false],
  ]);
});

// fails if: GPT-5.6 Luna by the subscription, which the Codex plan still offers, is moved; or one by the API key, or
// from before #1292 in a workspace with no subscription, is left on it
it("leaves GPT-5.6 Luna by the subscription, and from before #1292 in a workspace with a subscription", async () => {
  const deps = setUp();
  const acme = await ownerOfNewWorkspace(deps, ada, "Acme");
  const globex = await ownerOfNewWorkspace(deps, linus, "Globex");
  await deps.db.transaction((tx) =>
    insertConnectingSubscription(tx, acme.auth, {
      id: crypto.randomUUID(),
      connectionId: crypto.randomUUID(),
      authorizationId: crypto.randomUUID(),
      now: deps.clock.now(),
    }),
  );
  const bySubscription = await written(deps, acme.auth, "gpt-5.6-luna", "subscription");
  const fromBefore = await written(deps, acme.auth, "gpt-5.6-luna");
  const fromBeforeElsewhere = await written(deps, globex.auth, "gpt-5.6-luna");
  const subscriptionElsewhere = await written(deps, globex.auth, "gpt-5.6-luna", "subscription");

  await migrate(deps);

  const version = async (auth: AuthContext, agentId: string) => (await shown(deps, auth, agentId)).version;
  expect(await version(acme.auth, bySubscription)).toBe(1);
  expect(await version(acme.auth, fromBefore)).toBe(1);
  expect(await version(globex.auth, subscriptionElsewhere)).toBe(1);
  expect(await shown(deps, globex.auth, fromBeforeElsewhere)).toMatchObject({
    model: "gpt-6-luna",
    version: 2,
    editReason: "model_retired",
  });
  expect((await findAgentVersion(deps.db, globex.auth, fromBeforeElsewhere, 2))?.modelAccess).toBe("api");
});

// fails if: a default of Manage → Models on a retired model survives the migration, or another default is cleared
it("a default model of Manage → Models on a retired model goes back to Automatic; another stays", async () => {
  const deps = setUp();
  const acme = await ownerOfNewWorkspace(deps, ada, "Acme");
  const globex = await ownerOfNewWorkspace(deps, linus, "Globex");
  const none = { disabledProviders: [], disabledModels: [] };
  expect((await saveModelSettings(deps, acme.auth, { ...none, defaultModelId: "gpt-5" })).ok).toBe(true);
  expect((await saveModelSettings(deps, globex.auth, { ...none, defaultModelId: "gpt-6-sol" })).ok).toBe(true);

  await migrate(deps);

  const settings = async (auth: AuthContext) => {
    const result = await getModelSettings(deps, auth);
    if (!result.ok) throw new Error(result.error.code);
    return [result.value.defaultModelId, result.value.defaultModelChosen];
  };
  expect(await settings(acme.auth)).toEqual(["gpt-6-luna", false]);
  expect(await settings(globex.auth)).toEqual(["gpt-6-sol", true]);
});
