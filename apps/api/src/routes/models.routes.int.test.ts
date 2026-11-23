import {
  AgentResponse,
  InviteSentResponse,
  MemberResponse,
  MembersResponse,
  ModelListResponse,
  ModelSettingsResponse,
  Problem,
  WorkspaceResponse,
} from "@agora/contracts";
import { createOpenAiModels } from "@agora/domain";
import { makeTestDeps, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #950: Manage → Models, and what it changes for the agent form.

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
  return session;
}

async function memberOf(app: App, deps: TestDeps, owner: Headers, account: Account) {
  await expectJson(await send(app, owner, "POST", "/invites", { email: account.email }), 201, InviteSentResponse);
  const session = await signIn(deps, "google", account);
  const token = new URL(deps.mailer.lastLinkTo(account.email)).hash.replace(/^#token=/, "");
  await expectJson(await send(app, session, "POST", "/invites/accept", { token }), 200, WorkspaceResponse);
  return session;
}

const none = { disabledProviders: [], disabledModels: [], defaultModelId: null };

// fails if: the Owner cannot switch a model off or choose the default, or the agent form still offers the model off
it("the Owner switches a model off and picks the default; the form offers only the others, with the default", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");

  const before = await expectJson(await app.request("/models", { headers: owner }), 200, ModelSettingsResponse);
  const saved = await expectJson(
    await send(app, owner, "PUT", "/models", { ...none, disabledModels: ["test-small"], defaultModelId: "test-large" }),
    200,
    ModelSettingsResponse,
  );
  const offered = await expectJson(await app.request("/agents/models", { headers: owner }), 200, ModelListResponse);

  expect(before).toEqual({
    providers: [
      {
        id: "test",
        name: "test",
        enabled: true,
        status: "ready",
        models: [
          { id: "test-small", name: "Test small", enabled: true },
          { id: "test-large", name: "Test large", enabled: true },
        ],
      },
    ],
    defaultModelId: "test-small",
    defaultModelChosen: false,
  });
  expect(saved.providers[0]?.models).toEqual([
    { id: "test-small", name: "Test small", enabled: false },
    { id: "test-large", name: "Test large", enabled: true },
  ]);
  expect(saved.defaultModelId).toBe("test-large");
  expect(saved.defaultModelChosen).toBe(true);
  expect(offered).toEqual({
    models: [{ id: "test-large", name: "Test large", provider: "test" }],
    defaultModelId: "test-large",
  });
});

// fails if: the API creates or edits an agent with a model switched off, or answers anything but the model's refusal
it("creating or editing an agent with a model switched off is refused with 400", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const agent = await expectJson(await send(app, owner, "POST", "/agents", atlas), 201, AgentResponse);
  await expectJson(
    await send(app, owner, "PUT", "/models", { ...none, disabledProviders: ["test"] }),
    200,
    ModelSettingsResponse,
  );

  const creating = await expectJson(
    await send(app, owner, "POST", "/agents", { ...atlas, name: "Other" }),
    400,
    Problem,
  );
  const editing = await expectJson(
    await send(app, owner, "PUT", `/agents/${agent.id}`, { ...atlas, name: "Atlas 2" }),
    400,
    Problem,
  );

  expect(creating.code).toBe("model_not_supported");
  expect(editing.code).toBe("model_not_supported");
  const kept = await expectJson(await app.request(`/agents/${agent.id}`, { headers: owner }), 200, AgentResponse);
  expect(kept.model).toEqual({ id: "test-small", name: "Test small" });
});

// fails if: a default switched off or an id outside the catalog is saved, or the refusal is not the one the form reads
it.each([
  [
    { ...none, disabledModels: ["test-large"], defaultModelId: "test-large" },
    {
      code: "default_model_not_allowed",
      title: "The default model is switched off",
      detail: "Choose a default model that is on.",
    },
  ],
  [
    { ...none, disabledModels: ["gpt-404"] },
    {
      code: "model_not_supported",
      title: "The model is not available",
      detail: "Choose providers and models of the list.",
    },
  ],
])("saving %j answers 400 with %j", async (body, expected) => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");

  const refused = await expectJson(await send(app, owner, "PUT", "/models", body), 400, Problem);

  expect({ code: refused.code, title: refused.title, detail: refused.detail }).toEqual(expected);
});

// fails if: an empty id passes the contract and reaches the catalog check
it("saving an empty model id answers 400 validation_failed", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");

  const refused = await expectJson(
    await send(app, owner, "PUT", "/models", { ...none, disabledModels: [""] }),
    400,
    Problem,
  );

  expect(refused.code).toBe("validation_failed");
});

// fails if: a member, or a Manager (ADR-0107: People and Usage only), reads or changes the workspace's models
it.each(["member", "manager"] as const)(
  "a %s gets 403 reading or saving the models, and nothing changes",
  async (role) => {
    const deps = makeTestDeps();
    const app = createApp(deps);
    const owner = await ownerOf(app, deps, ada, "Acme");
    const member = await memberOf(app, deps, owner, grace);
    if (role === "manager") {
      const members = await expectJson(await app.request("/members", { headers: owner }), 200, MembersResponse);
      const graceId = members.members.find((person) => person.name === "Grace")?.userId;
      const named = await send(app, owner, "PUT", `/members/${graceId}/role`, { role: "manager" });
      expect((await expectJson(named, 200, MemberResponse)).role).toBe("manager");
    }

    const read = await expectJson(await app.request("/models", { headers: member }), 403, Problem);
    const saved = await expectJson(
      await send(app, member, "PUT", "/models", { ...none, disabledProviders: ["test"] }),
      403,
      Problem,
    );

    const ownersOnly = {
      code: "forbidden",
      title: "Forbidden",
      detail: "Only workspace Owners choose the models of the workspace.",
    };
    expect([read, saved].map(({ code, title, detail }) => ({ code, title, detail }))).toEqual([ownersOnly, ownersOnly]);
    const offered = await expectJson(await app.request("/agents/models", { headers: member }), 200, ModelListResponse);
    expect(offered.models).toHaveLength(2);
  },
);

// fails if: one workspace's models or default reach another's agent form
it("a workspace's choice of models stays in it", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await ownerOf(app, deps, ada, "Acme");
  const globex = await ownerOf(app, deps, linus, "Globex");

  await expectJson(
    await send(app, acme, "PUT", "/models", { ...none, disabledModels: ["test-small"], defaultModelId: "test-large" }),
    200,
    ModelSettingsResponse,
  );

  const offered = await expectJson(await app.request("/agents/models", { headers: globex }), 200, ModelListResponse);
  expect(offered).toEqual({
    models: [
      { id: "test-small", name: "Test small", provider: "test" },
      { id: "test-large", name: "Test large", provider: "test" },
    ],
    defaultModelId: "test-small",
  });
});

// fails if: a new workspace has no default, or defaults to the first of OpenAI's list over GPT-6 Luna (#1155)
it("a new workspace's default is GPT-6 Luna, and an agent created with the default the form offers uses it", async () => {
  const deps = makeTestDeps();
  const app = createApp({ ...deps, modelProviders: [createOpenAiModels(["gpt-6.2-astra", "gpt-6-luna"])] });
  const owner = await ownerOf(app, deps, ada, "Acme");

  const settings = await expectJson(await app.request("/models", { headers: owner }), 200, ModelSettingsResponse);
  const offered = await expectJson(await app.request("/agents/models", { headers: owner }), 200, ModelListResponse);
  const agent = await expectJson(
    await send(app, owner, "POST", "/agents", { ...atlas, model: offered.defaultModelId }),
    201,
    AgentResponse,
  );

  expect(settings.defaultModelId).toBe("gpt-6-luna");
  expect(offered.defaultModelId).toBe("gpt-6-luna");
  expect(agent.model).toEqual({ id: "gpt-6-luna", name: "GPT-6 Luna" });
});

// fails if: someone signed out reaches the models of a workspace
it("without a session, the models answer 401", async () => {
  const app = createApp(makeTestDeps());

  const read = await expectJson(await app.request("/models"), 401, Problem);

  expect(read.code).toBe("unauthorized");
});
