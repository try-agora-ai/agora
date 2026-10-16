import {
  AgentListResponse,
  AgentResponse,
  InviteSentResponse,
  MemberResponse,
  MeResponse,
  ModelListResponse,
  Problem,
  WorkspaceResponse,
} from "@agora/contracts";
import { makeTestDeps, signIn } from "@agora/domain/testing";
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

async function created(app: App, session: Headers, body = atlas) {
  return expectJson(await send(app, session, "POST", "/agents", body), 201, AgentResponse);
}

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
    version: 1,
    archived: false,
    createdBy: { id: owner.userId, name: "Ada" },
    editedBy: { id: owner.userId, name: "Ada" },
    canManage: true,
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
  });
});

// fails if: a member not allowed creates through the API, or sees that they may
it("a member not allowed lists the catalog but gets 403 creating; once allowed, creates", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const member = await memberOf(app, deps, owner.session, grace);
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
