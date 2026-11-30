import { readFileSync } from "node:fs";
import {
  AgentAccessRequestResponse,
  AgentListResponse,
  AgentResponse,
  AgentToolChoiceListResponse,
  CollectionListResponse,
  CollectionResponse,
  InviteSentResponse,
  MemberResponse,
  MeResponse,
  ModelListResponse,
  Problem,
  ToolResponse,
  WorkspaceResponse,
} from "@agora/contracts";
import { createMcpToolServer, createOpenAiModels, createSubscriptionModels } from "@agora/domain";
import { makeTestDeps, signIn, startFakeLinearMcpServer } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;
type Account = { subject: string; email: string; name: string };

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const atlas = { name: "Atlas", description: "Summarizes the Room", instructions: "Be brief.", model: "test-small" };
const LINEAR_TOKEN = "lin_api_dedicated-account";

const send = (app: App, session: Headers, method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { ...Object.fromEntries(session), "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

async function ownerOf(app: App, deps: TestDeps, account: Account, name: string) {
  const session = await signIn(deps, "google", account);
  await expectJson(await send(app, session, "POST", "/workspaces", { name }), 201, WorkspaceResponse);
  const me = await expectJson(await app.request("/me", { headers: session }), 200, MeResponse);
  return { session, userId: me.user.id };
}

/** The Owner invites `account`, who joins as a member. */
async function memberOf(app: App, deps: TestDeps, owner: Headers, account: Account) {
  await expectJson(await send(app, owner, "POST", "/invites", { email: account.email }), 201, InviteSentResponse);
  const session = await signIn(deps, "google", account);
  const token = new URL(deps.mailer.lastLinkTo(account.email)).hash.replace(/^#token=/, "");
  await expectJson(await send(app, session, "POST", "/invites/accept", { token }), 200, WorkspaceResponse);
  const me = await expectJson(await app.request("/me", { headers: session }), 200, MeResponse);
  return { session, userId: me.user.id };
}

async function created(app: App, session: Headers, body: Record<string, unknown> = atlas) {
  return expectJson(await send(app, session, "POST", "/agents", body), 201, AgentResponse);
}

// fails if: a version Agora saved (#1309) is shown as a person's, or without its reason, in the agent and the list
it("an agent moved off a retired model says Agora saved its version, and why", async () => {
  const deps = makeTestDeps({
    // The catalog as it was before #1309, for the agent's first version; the migration does not read it.
    modelProviders: [
      {
        listModels: async () => [
          { id: "gpt-6-luna", name: "GPT-6 Luna", provider: "openai" },
          { id: "gpt-5", name: "GPT-5", provider: "openai" },
        ],
      },
    ],
  });
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const agent = await created(app, owner.session, { ...atlas, model: "gpt-5" });
  const migration = new URL("../../../../packages/domain/migrations/0099_retired_models_move.sql", import.meta.url);
  await deps.db.$client.query(readFileSync(migration, "utf8"));

  const shown = await expectJson(await send(app, owner.session, "GET", `/agents/${agent.id}`), 200, AgentResponse);
  const listed = await expectJson(await send(app, owner.session, "GET", "/agents"), 200, AgentListResponse);

  const moved = {
    model: { id: "gpt-6-luna", name: "GPT-6 Luna" },
    version: 2,
    createdBy: { id: owner.userId, name: "Ada" },
    editedBy: null,
    editReason: "model_retired",
  };
  expect(shown).toMatchObject(moved);
  expect(listed.agents).toEqual([expect.objectContaining(moved)]);
  expect(agent).toMatchObject({ editedBy: { id: owner.userId, name: "Ada" }, editReason: null });
});

// fails if: GET /models omits the authenticated workspace when listing subscriptions
it("lists subscriptions only for the authenticated internal workspace", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const first = await ownerOf(app, deps, ada, "Internal");
  const second = await ownerOf(app, deps, linus, "External");
  const me = await expectJson(await app.request("/me", { headers: first.session }), 200, MeResponse);
  const scoped = createApp({
    ...deps,
    modelProviders: createSubscriptionModels({
      providers: ["openai-codex", "anthropic"],
      workspaceIds: [me.workspace?.id.slice("workspace_".length) ?? ""],
    }),
  });
  const inside = await expectJson(
    await scoped.request("/agents/models", { headers: first.session }),
    200,
    ModelListResponse,
  );
  const outside = await expectJson(
    await scoped.request("/agents/models", { headers: second.session }),
    200,
    ModelListResponse,
  );
  // #1292: the subscription's way to each model has an id of its own.
  expect(inside.models.map((model) => model.id)).toEqual([
    "subscription:gpt-6.1-sol",
    "subscription:gpt-6-sol",
    "subscription:gpt-6-luna",
    "subscription:gpt-6-astra",
    "subscription:gpt-5.6-sol",
    "subscription:gpt-5.6-luna",
    "subscription:gpt-5.6-terra",
    "subscription:gpt-5.5",
    "subscription:gpt-5.3-codex",
    "subscription:claude-sonnet-4-6",
  ]);
  expect(outside.models).toEqual([]);
});

// fails if: creating does not answer the agent with version 1, or the list does not show it
it("an Owner creates an agent and it is listed in the catalog", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");

  const agent = await created(app, owner.session);

  expect(agent).toEqual({
    id: expect.stringMatching(/^agent_/),
    name: "Atlas",
    description: "Summarizes the Room",
    instructions: "Be brief.",
    model: { id: "test-small", name: "Test small" },
    reasoningLevel: "low",
    version: 1,
    archived: false,
    createdBy: { id: owner.userId, name: "Ada" },
    editedBy: { id: owner.userId, name: "Ada" },
    editReason: null,
    canManage: true,
    tools: [],
    skills: [],
    // #1409 (ADR-0170): created without Collections, it reads the workspace's Company.
    collections: [{ id: expect.stringMatching(/^collection_/), name: "Company" }],
    hiddenCollectionCount: 0,
    // #1043 (F8): no calendar invites are configured in the tests.
    inviteEmail: null,
  });
  const list = await expectJson(await app.request("/agents", { headers: owner.session }), 200, AgentListResponse);
  expect(list).toEqual({ agents: [agent], canCreate: true });
  const card = await expectJson(
    await app.request(`/agents/${agent.id}`, { headers: owner.session }),
    200,
    AgentResponse,
  );
  expect(card).toEqual(agent);
});

// fails if: the form cannot learn the models, or learns them from somewhere other than the providers
it("lists the models of the providers", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");

  const models = await expectJson(
    await app.request("/agents/models", { headers: owner.session }),
    200,
    ModelListResponse,
  );

  expect(models).toEqual({
    models: [
      { id: "test-small", name: "Test small", provider: "test" },
      { id: "test-large", name: "Test large", provider: "test" },
    ],
    defaultModelId: "test-small",
  });
});

// fails if: the form is offered an OpenAI model the environment's key may not call (#646)
it("lists only the OpenAI models the environment enables", async () => {
  const deps = makeTestDeps();
  const app = createApp({ ...deps, modelProviders: [createOpenAiModels(["gpt-6-sol"])] });
  const owner = await ownerOf(app, deps, ada, "Acme");

  const models = await expectJson(
    await app.request("/agents/models", { headers: owner.session }),
    200,
    ModelListResponse,
  );

  expect(models).toEqual({
    models: [{ id: "gpt-6-sol", name: "GPT-6 Sol", provider: "openai" }],
    defaultModelId: "gpt-6-sol",
  });
});

// fails if: a member not allowed creates through the API, or sees that they may
it("a member not allowed lists the catalog but gets 403 creating; once allowed, creates", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const member = await memberOf(app, deps, owner.session, grace);
  // #948: "not allowed" needs Governance on Owners only; a new workspace lets everyone create agents.
  await send(app, owner.session, "PUT", "/governance", {
    agentCreation: { rule: "owners", groupIds: [] },
    skillCreation: { rule: "everyone", groupIds: [] },
  });
  const agent = await created(app, owner.session);

  const list = await expectJson(await app.request("/agents", { headers: member.session }), 200, AgentListResponse);
  expect({ canCreate: list.canCreate, canManage: list.agents.map((listed) => listed.canManage) }).toEqual({
    canCreate: false,
    canManage: [false],
  });
  const refused = await expectJson(
    await send(app, member.session, "POST", "/agents", { ...atlas, name: "Scout" }),
    403,
    Problem,
  );
  expect(refused.code).toBe("forbidden");
  const editRefused = await expectJson(
    await send(app, member.session, "PUT", `/agents/${agent.id}`, atlas),
    403,
    Problem,
  );
  expect(editRefused.code).toBe("forbidden");

  await expectJson(
    await send(app, owner.session, "PUT", `/members/${member.userId}/agent-permission`, { allowed: true }),
    200,
    MemberResponse,
  );
  const own = await created(app, member.session, { ...atlas, name: "Scout" });
  expect(own.canManage).toBe(true);
});

// fails if: a name or field the contract refuses reaches the database, or the refusal does not name the field
it.each([
  { name: "a name with @", body: { ...atlas, name: "At@las" }, detail: "name: The name cannot contain @." },
  {
    name: "a name with a line break",
    body: { ...atlas, name: "At\nlas" },
    detail: "name: The name cannot contain line breaks.",
  },
  {
    name: "a name ending in a line break",
    body: { ...atlas, name: "Atlas\n" },
    detail: "name: The name cannot contain line breaks.",
  },
  {
    name: "a name of 31 characters",
    body: { ...atlas, name: "a".repeat(31) },
    detail: "name: Use at most 30 characters.",
  },
  { name: "an empty name", body: { ...atlas, name: " " }, detail: "name: Enter a name for the agent." },
  { name: "empty instructions", body: { ...atlas, instructions: "" }, detail: "instructions: Enter the instructions." },
])("creating with $name answers 400 naming the field", async ({ body, detail }) => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");

  const refused = await expectJson(await send(app, owner.session, "POST", "/agents", body), 400, Problem);

  expect({ code: refused.code, detail: refused.detail }).toEqual({ code: "validation_failed", detail });
  const list = await expectJson(await app.request("/agents", { headers: owner.session }), 200, AgentListResponse);
  expect(list.agents).toEqual([]);
});

// fails if: a model outside the providers' list, or a taken name, is accepted through the API
it("a model no provider lists answers 400, and a taken name 409, each naming the field", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  await created(app, owner.session);

  const model = await expectJson(
    await send(app, owner.session, "POST", "/agents", { ...atlas, name: "Scout", model: "gpt-imaginary" }),
    400,
    Problem,
  );
  const taken = await expectJson(
    await send(app, owner.session, "POST", "/agents", { ...atlas, name: "ATLAS" }),
    409,
    Problem,
  );

  expect({ code: model.code, detail: model.detail }).toEqual({
    code: "model_not_supported",
    detail: "model: Choose one of the models offered.",
  });
  expect({ code: taken.code, detail: taken.detail }).toEqual({
    code: "agent_name_taken",
    detail: "name: Another agent in this workspace has this name.",
  });
});

// fails if: editing does not answer the new version, or saving without a change creates one
it("editing answers version 2; saving the same fields again keeps it", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const agent = await created(app, owner.session);

  const renamed = { ...atlas, name: "Análise de Mercado" };
  const edited = await expectJson(
    await send(app, owner.session, "PUT", `/agents/${agent.id}`, renamed),
    200,
    AgentResponse,
  );
  const again = await expectJson(
    await send(app, owner.session, "PUT", `/agents/${agent.id}`, renamed),
    200,
    AgentResponse,
  );

  expect([edited.name, edited.version, again.version]).toEqual(["Análise de Mercado", 2, 2]);
});

// #1302: fails if: a new agent does not answer at `low`, the level chosen is not saved and answered, or a level the
// contract does not have is accepted
it("an agent answers its reasoning level, low by default; a level that does not exist answers 400", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const agent = await created(app, owner.session);

  const raised = await expectJson(
    await send(app, owner.session, "PUT", `/agents/${agent.id}`, { ...atlas, reasoningLevel: "high" }),
    200,
    AgentResponse,
  );
  const refused = await send(app, owner.session, "PUT", `/agents/${agent.id}`, { ...atlas, reasoningLevel: "max" });

  expect([agent.reasoningLevel, raised.reasoningLevel, raised.version, refused.status]).toEqual([
    "low",
    "high",
    2,
    400,
  ]);
});

// fails if: archive and restore are not reachable, or restoring onto a taken name is not a 409 on the name
it("archives and restores; restoring onto a taken name answers 409 until a new name is given", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const agent = await created(app, owner.session);

  const archived = await expectJson(
    await send(app, owner.session, "POST", `/agents/${agent.id}/archive`),
    200,
    AgentResponse,
  );
  expect(archived.archived).toBe(true);
  await created(app, owner.session);
  const taken = await expectJson(
    await send(app, owner.session, "POST", `/agents/${agent.id}/restore`, {}),
    409,
    Problem,
  );
  expect(taken.code).toBe("agent_name_taken");
  const edit = await expectJson(await send(app, owner.session, "PUT", `/agents/${agent.id}`, atlas), 409, Problem);
  expect(edit.code).toBe("agent_archived");

  const restored = await expectJson(
    await send(app, owner.session, "POST", `/agents/${agent.id}/restore`, { name: "Atlas Classic" }),
    200,
    AgentResponse,
  );
  expect([restored.archived, restored.name, restored.version]).toEqual([false, "Atlas Classic", 2]);
});

// fails if: a person of another workspace learns that the agent exists, or changes it
it("a person of another workspace gets 404 on every route of an agent of this one", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const outsider = await ownerOf(app, deps, linus, "Globex");
  const agent = await created(app, owner.session);

  const statuses = [
    (await app.request(`/agents/${agent.id}`, { headers: outsider.session })).status,
    (await send(app, outsider.session, "PUT", `/agents/${agent.id}`, atlas)).status,
    (await send(app, outsider.session, "POST", `/agents/${agent.id}/archive`)).status,
    (await send(app, outsider.session, "POST", `/agents/${agent.id}/restore`, {})).status,
  ];

  expect(statuses).toEqual([404, 404, 404, 404]);
  const list = await expectJson(await app.request("/agents", { headers: outsider.session }), 200, AgentListResponse);
  expect(list.agents).toEqual([]);
});

// fails if: the catalog answers without a session
it("without a session the catalog answers 401", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);

  const res = await app.request("/agents");

  expect((await expectJson(res, 401, Problem)).code).toBe("unauthorized");
});

// fails if: the Tools chosen are not saved or not answered, or a Tool of another workspace is accepted
it("an agent is given a Tool of its workspace and answers it; one of another workspace answers 422", async () => {
  const linear = await startFakeLinearMcpServer(LINEAR_TOKEN);
  try {
    const deps = makeTestDeps({ toolServer: createMcpToolServer({ allowedHosts: [linear.host] }) });
    const app = createApp(deps);
    const owner = await ownerOf(app, deps, ada, "Acme");
    const other = await ownerOf(app, deps, linus, "Globex");
    const toolOf = async (session: Headers) => {
      const body = { name: "Linear", serverUrl: linear.url, token: LINEAR_TOKEN, accountName: "bot", audience: null };
      return expectJson(await send(app, session, "POST", "/library/tools", body), 201, ToolResponse);
    };
    const ours = await toolOf(owner.session);
    const theirs = await toolOf(other.session);
    const agent = await created(app, owner.session, { ...atlas, toolIds: [ours.id] });

    const refused = await send(app, owner.session, "PUT", `/agents/${agent.id}`, { ...atlas, toolIds: [theirs.id] });
    const kept = await send(app, owner.session, "PUT", `/agents/${agent.id}`, { ...atlas, name: "Scout" });

    expect(agent.tools).toEqual([{ id: ours.id, name: "Linear" }]);
    expect(await expectJson(refused, 422, Problem)).toMatchObject({
      code: "validation_failed",
      detail: "toolIds: Choose Tools of this workspace that are not retired.",
    });
    expect((await expectJson(kept, 200, AgentResponse)).tools).toEqual([{ id: ours.id, name: "Linear" }]);
  } finally {
    await linear.close();
  }
});

// fails if: whoever may create agents cannot list the Tools to pick, a member not allowed learns them, or the answer
// carries the token, the account or another workspace's Tool (#390)
it("the Tools to pick for an agent: listed for who creates agents, 404 for a member not allowed", async () => {
  const linear = await startFakeLinearMcpServer(LINEAR_TOKEN);
  try {
    const deps = makeTestDeps({ toolServer: createMcpToolServer({ allowedHosts: [linear.host] }) });
    const app = createApp(deps);
    const owner = await ownerOf(app, deps, ada, "Acme");
    const member = await memberOf(app, deps, owner.session, grace);
    // #948: "not allowed" needs Governance on Owners only; a new workspace lets everyone create agents.
    await send(app, owner.session, "PUT", "/governance", {
      agentCreation: { rule: "owners", groupIds: [] },
      skillCreation: { rule: "everyone", groupIds: [] },
    });
    const other = await ownerOf(app, deps, linus, "Globex");
    const body = { name: "Linear", serverUrl: linear.url, token: LINEAR_TOKEN, accountName: "bot", audience: null };
    const ours = await expectJson(await send(app, owner.session, "POST", "/library/tools", body), 201, ToolResponse);

    const refused = await app.request("/agents/tools", { headers: member.session });
    await expectJson(
      await send(app, owner.session, "PUT", `/members/${member.userId}/agent-permission`, { allowed: true }),
      200,
      MemberResponse,
    );
    const allowed = await app.request("/agents/tools", { headers: member.session });
    const elsewhere = await app.request("/agents/tools", { headers: other.session });

    expect((await expectJson(refused, 404, Problem)).code).toBe("not_found");
    const listed = await expectJson(allowed, 200, AgentToolChoiceListResponse);
    expect(listed).toEqual({ tools: [{ id: ours.id, name: "Linear", serverUrl: linear.url, audience: null }] });
    expect(JSON.stringify(listed)).not.toContain(LINEAR_TOKEN);
    expect(await expectJson(elsewhere, 200, AgentToolChoiceListResponse)).toEqual({ tools: [] });
  } finally {
    await linear.close();
  }
});

// #753 (ADR-0082): the Collections an agent knows, named only to who reads them.

// fails if: an agent shows a member who does not read all it knows anything of it (#945: 404), a member saves an agent
// with a Collection they do not read, or a Collection of another workspace is saved
it("an agent is hidden from who does not read all it knows; saving one unread answers 403, another workspace's 422", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const other = await ownerOf(app, deps, linus, "Globex");
  const member = await memberOf(app, deps, owner.session, grace);
  await expectJson(
    await send(app, owner.session, "PUT", `/members/${member.userId}/agent-permission`, { allowed: true }),
    200,
    MemberResponse,
  );
  const collectionOf = async (session: Headers, name: string) =>
    expectJson(await send(app, session, "POST", "/collections", { name, items: [] }), 201, CollectionResponse);
  const sales = await collectionOf(owner.session, "Sales playbook");
  const docs = await collectionOf(owner.session, "Product docs");
  const theirs = await collectionOf(other.session, "Globex wiki");
  expect((await send(app, owner.session, "PUT", `/collections/${docs.id}/grants/${member.userId}`)).status).toBe(204);

  const agent = await created(app, owner.session, { ...atlas, collectionIds: [sales.id, docs.id] });
  const seen = await app.request(`/agents/${agent.id}`, { headers: member.session });
  const unread = await send(app, member.session, "POST", "/agents", {
    ...atlas,
    name: "Scout",
    collectionIds: [sales.id],
  });
  const read = await send(app, member.session, "POST", "/agents", {
    ...atlas,
    name: "Scout",
    collectionIds: [docs.id],
  });
  const foreign = await send(app, owner.session, "PUT", `/agents/${agent.id}`, {
    ...atlas,
    collectionIds: [theirs.id],
  });

  expect([agent.collections, agent.hiddenCollectionCount]).toEqual([
    [
      { id: docs.id, name: "Product docs" },
      { id: sales.id, name: "Sales playbook" },
    ],
    0,
  ]);
  const text = await seen.clone().text();
  expect(text).not.toContain("Sales playbook");
  expect((await expectJson(seen, 404, Problem)).code).toBe("not_found");
  expect(await expectJson(unread, 403, Problem)).toMatchObject({
    code: "forbidden",
    title: "You don't have access to all of this agent's Collections",
    detail: "Ask an Owner for access to the Collections this agent knows.",
  });
  expect((await expectJson(read, 201, AgentResponse)).collections).toEqual([{ id: docs.id, name: "Product docs" }]);
  expect(await expectJson(foreign, 422, Problem)).toMatchObject({
    code: "validation_failed",
    title: "A Collection is not available",
    detail: "collectionIds: Choose Collections of this workspace that were not removed.",
  });
  const after = await expectJson(
    await app.request(`/agents/${agent.id}`, { headers: owner.session }),
    200,
    AgentResponse,
  );
  expect(after.version).toBe(1);
});

// fails if: a person's request for the agent's Collections names one to them, asks for one they read, emails the Owners
// twice for a resend, or answers anything but 404 to another workspace, or 409 to someone with nothing to ask (#756)
it("a member asks the Owners for the Collections of an agent they cannot read, and only learns how many", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const member = await memberOf(app, deps, owner.session, grace);
  const collection = async (name: string) =>
    expectJson(await send(app, owner.session, "POST", "/collections", { name, items: [] }), 201, CollectionResponse);
  const [docs, pricing] = [await collection("Product docs"), await collection("Pricing")];
  expect((await send(app, owner.session, "PUT", `/collections/${docs.id}/grants/${member.userId}`)).status).toBe(204);
  const agent = await created(app, owner.session, { ...atlas, collectionIds: [docs.id, pricing.id] });
  const path = `/agents/${agent.id}/access-requests`;
  const eventId = "0199e5c2-7f3a-7b4c-8d5e-6f708192a756";
  const sentBefore = deps.mailer.sent.length;

  const asked = await send(app, member.session, "POST", path, { eventId });
  const again = await send(app, member.session, "POST", path, { eventId });

  expect(await expectJson(asked, 201, AgentAccessRequestResponse)).toEqual({ hiddenCollectionCount: 1 });
  expect(await expectJson(again, 200, AgentAccessRequestResponse)).toEqual({ hiddenCollectionCount: 1 });
  const emails = deps.mailer.sent.slice(sentBefore);
  expect(emails.map((email) => email.to)).toEqual(["ada@acme.test"]);
  expect(emails[0]?.text).toContain("Pricing");
  expect(emails[0]?.text).not.toContain("Product docs");
  const ownersOwn = await send(app, owner.session, "POST", path, { eventId: "0199e5c2-7f3a-7b4c-8d5e-6f708192a757" });
  expect(await expectJson(ownersOwn, 409, Problem)).toMatchObject({
    code: "nothing_to_request",
    title: "Nothing to request",
    detail: "You can already read everything this agent knows.",
  });
  const reused = await send(app, owner.session, "POST", path, { eventId });
  expect(await expectJson(reused, 409, Problem)).toMatchObject({
    code: "event_id_conflict",
    title: "Event id already used",
    detail: "This eventId was already used for another request. Send it with a new eventId.",
  });
  const outsider = await ownerOf(app, deps, linus, "Globex");
  const foreign = await send(app, outsider.session, "POST", path, { eventId: "0199e5c2-7f3a-7b4c-8d5e-6f708192a758" });
  expect(await expectJson(foreign, 404, Problem)).toMatchObject({ code: "not_found", title: "Not found" });
  expect((await send(app, member.session, "POST", path, { eventId: "not-a-uuid" })).status).toBe(400);
});

// fails if: past 20 requests in an hour a person is not refused with a 429 rate_limited, its message and when to try
// again, or another refusal says when to try again (#968)
it("past 20 requests for an agent's Collections in an hour, a person gets 429 with retry-after", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const member = await memberOf(app, deps, owner.session, grace);
  const pricing = await expectJson(
    await send(app, owner.session, "POST", "/collections", { name: "Pricing", items: [] }),
    201,
    CollectionResponse,
  );
  const agent = await created(app, owner.session, { ...atlas, collectionIds: [pricing.id] });
  const path = `/agents/${agent.id}/access-requests`;
  const ownersOwn = await send(app, owner.session, "POST", path, { eventId: "0199e5c2-7f3a-7b4c-8d5e-6f708192a967" });
  expect(ownersOwn.status).toBe(409);
  // Only the limit says when to try again.
  expect(ownersOwn.headers.get("retry-after")).toBeNull();
  const eventId = "0199e5c2-7f3a-7b4c-8d5e-6f708192a968";
  for (let ask = 0; ask < 20; ask += 1) {
    expect((await send(app, member.session, "POST", path, { eventId })).status).toBeLessThan(300);
  }

  const limited = await send(app, member.session, "POST", path, { eventId });

  expect(await expectJson(limited, 429, Problem)).toMatchObject({
    code: "rate_limited",
    title: "Too many access requests",
    detail: "You asked for access too many times in the last hour. Wait before asking again.",
  });
  expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(3500);
});

// fails if: POST /agents without Collections leaves the agent without the Company, or one with an empty choice gets it
// (#1409, ADR-0170)
it("an agent created through the API without Collections reads the Company; an empty choice keeps none", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const listed = await expectJson(
    await app.request("/collections", { headers: owner.session }),
    200,
    CollectionListResponse,
  );
  const company = listed.collections.find((collection) => collection.isCompany);

  expect((await created(app, owner.session)).collections).toEqual([{ id: company?.id, name: "Company" }]);
  expect((await created(app, owner.session, { ...atlas, name: "Scout", collectionIds: [] })).collections).toEqual([]);
});
