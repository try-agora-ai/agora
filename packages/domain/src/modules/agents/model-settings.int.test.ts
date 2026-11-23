import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeModelProvider } from "../../testing/fakes/model-provider.ts";
import { holdingWorkspace, lockWaiters, startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { createAgent } from "./create-agent.ts";
import { editAgent } from "./edit-agent.ts";
import { getAgent } from "./get-agent.ts";
import { getModelSettings, saveModelSettings } from "./model-settings.ts";
import { catalogSource, listAllowedModels } from "./models.ts";

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const caio = { subject: "google-caio", email: "caio@other.test", name: "Caio" };

const atlas = {
  name: "Atlas",
  description: "Summarizes the Room",
  instructions: "Answer in three bullet points.",
  model: "test-small",
};

// Two providers, so switching one off leaves the other.
const twoProviders = () =>
  makeTestDeps({
    modelProviders: [
      new FakeModelProvider([
        { id: "test-small", name: "Test small", provider: "test" },
        { id: "test-large", name: "Test large", provider: "test" },
      ]),
      new FakeModelProvider([{ id: "other-1", name: "Other one", provider: "openai" }]),
    ],
  });

const none = { disabledProviders: [], disabledModels: [], defaultModelId: null };

// fails if: saving models skips the workspace lock shared with agent creation
it("saving the model choice waits for the workspace row", async () => {
  const deps = twoProviders();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const saving = await holdingWorkspace(auth.workspaceId, async () => {
    const { pending } = await startAndWait(1, () =>
      saveModelSettings(deps, auth, {
        ...none,
        disabledModels: ["test-small"],
      }),
    );
    expect(await lockWaiters()).toBe(1);
    return { pending };
  });
  expect((await saving.pending).ok).toBe(true);
});

// fails if: an agent waiting behind a model change validates the choice read before the workspace lock
it.each(["create", "edit"] as const)(
  "%s refuses a model disabled while waiting for the workspace",
  async (operation) => {
    const deps = twoProviders();
    const { auth } = await ownerOfNewWorkspace(deps, ada);
    const original = await createAgent(deps, auth, atlas);
    if (!original.ok) throw new Error(original.error.code);
    const [saving, writing] = await holdingWorkspace(auth.workspaceId, async () => {
      const { pending: saving } = await startAndWait(1, () =>
        saveModelSettings(deps, auth, {
          ...none,
          disabledModels: ["test-small"],
        }),
      );
      const { pending: writing } = await startAndWait(2, () =>
        operation === "create"
          ? createAgent(deps, auth, { ...atlas, name: "New agent" })
          : editAgent(deps, auth, original.value.id, { ...atlas, name: "Renamed agent" }),
      );
      return [saving, writing] as const;
    });
    expect((await saving).ok).toBe(true);
    expect(await writing).toEqual({ ok: false, error: { code: "model_not_supported" } });
    const kept = await getAgent(deps, auth, original.value.id);
    expect(kept.ok && kept.value.name).toBe("Atlas");
  },
);

// fails if: a workspace that never saved a choice reads a model off, or has no default (#1155)
it("without a choice, every provider and model of the catalog is on and the first model is the default", async () => {
  const deps = twoProviders();
  const owner = await ownerOfNewWorkspace(deps, ada);

  const settings = await getModelSettings(deps, owner.auth);

  expect(settings.ok && settings.value).toEqual({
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
      {
        id: "openai",
        name: "OpenAI",
        enabled: true,
        status: "ready",
        models: [{ id: "other-1", name: "Other one", enabled: true }],
      },
    ],
    defaultModelId: "test-small",
    defaultModelChosen: false,
  });
  expect(await listAllowedModels(deps, owner.auth)).toEqual({
    models: [
      { id: "test-small", name: "Test small", provider: "test" },
      { id: "test-large", name: "Test large", provider: "test" },
      { id: "other-1", name: "Other one", provider: "openai" },
    ],
    defaultModelId: "test-small",
  });
});

// A catalog where GPT-6 Luna is on but not first, as an OpenAI key lists it.
const withLuna = () =>
  makeTestDeps({
    modelProviders: [
      new FakeModelProvider([
        { id: "gpt-5", name: "GPT-5", provider: "openai" },
        { id: "gpt-6-sol", name: "GPT-6 Sol", provider: "openai" },
        { id: "gpt-6-luna", name: "GPT-6 Luna", provider: "openai" },
      ]),
    ],
  });

// fails if: a new workspace defaults to the first model of the catalog, or to none, while GPT-6 Luna is on (#1155)
it("a new workspace's default is GPT-6 Luna while the catalog has it on", async () => {
  const deps = withLuna();
  const owner = await ownerOfNewWorkspace(deps, ada);

  const settings = await getModelSettings(deps, owner.auth);

  expect(settings.ok && settings.value.defaultModelId).toBe("gpt-6-luna");
  expect((await listAllowedModels(deps, owner.auth)).defaultModelId).toBe("gpt-6-luna");
});

// fails if: GPT-6 Luna stays the default once switched off, or overrides the default an Owner chose (#1155)
it("with GPT-6 Luna off the default is the first model on, and an Owner's choice comes before GPT-6 Luna", async () => {
  const deps = withLuna();
  const owner = await ownerOfNewWorkspace(deps, ada);

  const off = await saveModelSettings(deps, owner.auth, { ...none, disabledModels: ["gpt-5", "gpt-6-luna"] });
  expect(off.ok && off.value.defaultModelId).toBe("gpt-6-sol");

  const chosen = await saveModelSettings(deps, owner.auth, { ...none, defaultModelId: "gpt-5" });
  expect(chosen.ok && chosen.value.defaultModelId).toBe("gpt-5");
  expect((await listAllowedModels(deps, owner.auth)).defaultModelId).toBe("gpt-5");

  const cleared = await saveModelSettings(deps, owner.auth, none);
  expect(cleared.ok && cleared.value.defaultModelId).toBe("gpt-6-luna");
});

// fails if: Manage cannot tell a computed default from the Owner's, so a switch saved pins GPT-6 Luna's fallback, or
// choosing the model that is already the computed default does not record it (#1155)
it("the default says whether the Owner chose it, and choosing the computed one records it", async () => {
  const deps = withLuna();
  const owner = await ownerOfNewWorkspace(deps, ada);

  const fresh = await getModelSettings(deps, owner.auth);
  expect(fresh.ok && [fresh.value.defaultModelId, fresh.value.defaultModelChosen]).toEqual(["gpt-6-luna", false]);
  // A switch saved without a choice sends none: GPT-6 Luna off, then on again, is the default again.
  const off = await saveModelSettings(deps, owner.auth, { ...none, disabledModels: ["gpt-6-luna"] });
  expect(off.ok && [off.value.defaultModelId, off.value.defaultModelChosen]).toEqual(["gpt-5", false]);
  const on = await saveModelSettings(deps, owner.auth, none);
  expect(on.ok && [on.value.defaultModelId, on.value.defaultModelChosen]).toEqual(["gpt-6-luna", false]);

  const chosen = await saveModelSettings(deps, owner.auth, { ...none, defaultModelId: "gpt-6-luna" });
  expect(chosen.ok && [chosen.value.defaultModelId, chosen.value.defaultModelChosen]).toEqual(["gpt-6-luna", true]);
});

// fails if: giving a workspace its default moves an agent it already had to that model (#1155)
it("the default a workspace now has leaves the model of its existing agents as it was", async () => {
  const deps = withLuna();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const created = await createAgent(deps, owner.auth, { ...atlas, model: "gpt-5" });
  if (!created.ok) throw new Error(created.error.code);

  expect((await listAllowedModels(deps, owner.auth)).defaultModelId).toBe("gpt-6-luna");
  await saveModelSettings(deps, owner.auth, { ...none, defaultModelId: "gpt-6-sol" });

  const kept = await getAgent(deps, owner.auth, created.value.id);
  expect(kept.ok && [kept.value.model.id, kept.value.version]).toEqual(["gpt-5", 1]);
});

// fails if: one workspace switching GPT-6 Luna off changes the default of another (#1155)
it("each workspace's default falls back on its own choice only", async () => {
  const deps = withLuna();
  const acme = await ownerOfNewWorkspace(deps, ada);
  const other = await ownerOfNewWorkspace(deps, caio, "Other");

  await saveModelSettings(deps, acme.auth, { ...none, disabledModels: ["gpt-6-luna"] });

  expect((await listAllowedModels(deps, acme.auth)).defaultModelId).toBe("gpt-5");
  expect((await listAllowedModels(deps, other.auth)).defaultModelId).toBe("gpt-6-luna");
});

// fails if: a model switched off is still offered, or creating an agent with it is accepted
it("a model switched off is not offered, and creating an agent with it is refused", async () => {
  const deps = twoProviders();
  const owner = await ownerOfNewWorkspace(deps, ada);

  const saved = await saveModelSettings(deps, owner.auth, { ...none, disabledModels: ["test-small"] });

  expect(saved.ok && saved.value.providers[0]?.models).toEqual([
    { id: "test-small", name: "Test small", enabled: false },
    { id: "test-large", name: "Test large", enabled: true },
  ]);
  expect((await listAllowedModels(deps, owner.auth)).models.map((model) => model.id)).toEqual([
    "test-large",
    "other-1",
  ]);
  const created = await createAgent(deps, owner.auth, atlas);
  expect(!created.ok && created.error.code).toBe("model_not_supported");
});

// fails if: switching a provider off leaves its models offered, or touches the other provider's
it("a provider switched off takes all its models out, and only its own", async () => {
  const deps = twoProviders();
  const owner = await ownerOfNewWorkspace(deps, ada);

  const saved = await saveModelSettings(deps, owner.auth, { ...none, disabledProviders: ["test"] });

  expect(saved.ok && saved.value.providers.map((provider) => [provider.id, provider.enabled])).toEqual([
    ["test", false],
    ["openai", true],
  ]);
  expect((await listAllowedModels(deps, owner.auth)).models.map((model) => model.id)).toEqual(["other-1"]);
  const created = await createAgent(deps, owner.auth, { ...atlas, model: "test-large" });
  expect(!created.ok && created.error.code).toBe("model_not_supported");
  const other = await createAgent(deps, owner.auth, { ...atlas, model: "other-1" });
  expect(other.ok && other.value.model).toEqual({ id: "other-1", name: "Other one" });
});

// fails if: an agent loses its model when it is switched off, or an edit keeping that model is accepted
it("an agent keeps a model switched off until edited, and saving it with that model is refused", async () => {
  const deps = twoProviders();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const created = await createAgent(deps, owner.auth, atlas);
  if (!created.ok) throw new Error(created.error.code);

  await saveModelSettings(deps, owner.auth, { ...none, disabledModels: ["test-small"] });

  const kept = await getAgent(deps, owner.auth, created.value.id);
  expect(kept.ok && kept.value.model).toEqual({ id: "test-small", name: "Test small" });
  const edited = await editAgent(deps, owner.auth, created.value.id, { ...atlas, name: "Atlas 2" });
  expect(!edited.ok && edited.error.code).toBe("model_not_supported");
  const moved = await editAgent(deps, owner.auth, created.value.id, { ...atlas, model: "test-large" });
  expect(moved.ok && moved.value.model.id).toBe("test-large");
});

// fails if: the default is not kept, or a default switched off later still counts as one
it("the default model is kept, and gives way to the first model on when it is switched off", async () => {
  const deps = twoProviders();
  const owner = await ownerOfNewWorkspace(deps, ada);

  await saveModelSettings(deps, owner.auth, { ...none, defaultModelId: "other-1" });
  expect((await listAllowedModels(deps, owner.auth)).defaultModelId).toBe("other-1");
  const read = await getModelSettings(deps, owner.auth);
  expect(read.ok && read.value.defaultModelId).toBe("other-1");

  // Written by hand: saving refuses a default switched off (below), but the catalog can change under a saved one.
  await deps.db.$client.query("update model_setting set disabled_providers = '{openai}' where workspace_id = $1", [
    owner.auth.workspaceId,
  ]);
  expect((await listAllowedModels(deps, owner.auth)).defaultModelId).toBe("test-small");
  const after = await getModelSettings(deps, owner.auth);
  expect(after.ok && after.value.defaultModelId).toBe("test-small");
});

// fails if: a default switched off, or an id outside the catalog, is saved
it.each([
  [{ ...none, disabledModels: ["test-large"], defaultModelId: "test-large" }, "default_model_not_allowed"],
  [{ ...none, disabledProviders: ["openai"], defaultModelId: "other-1" }, "default_model_not_allowed"],
  [{ ...none, defaultModelId: "gpt-404" }, "default_model_not_allowed"],
  [{ ...none, disabledModels: ["gpt-404"] }, "model_not_supported"],
  [{ ...none, disabledProviders: ["nobody"] }, "model_not_supported"],
])("saving %j is refused with %s", async (input, code) => {
  const deps = twoProviders();
  const owner = await ownerOfNewWorkspace(deps, ada);

  const saved = await saveModelSettings(deps, owner.auth, input);

  expect(!saved.ok && saved.error.code).toBe(code);
  const read = await getModelSettings(deps, owner.auth);
  expect(read.ok && read.value.providers.every((provider) => provider.enabled)).toBe(true);
});

// fails if: a member reads or changes the workspace's models
it("only an Owner reads and saves the models of the workspace", async () => {
  const deps = twoProviders();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, bea, "member");

  const read = await getModelSettings(deps, member.auth);
  const saved = await saveModelSettings(deps, member.auth, { ...none, disabledProviders: ["test"] });

  expect(!read.ok && read.error.code).toBe("forbidden");
  expect(!saved.ok && saved.error.code).toBe("forbidden");
  expect((await listAllowedModels(deps, owner.auth)).models).toHaveLength(3);
});

// fails if: one workspace's choice switches models off, or sets the default, in another
it("each workspace has its own models and default", async () => {
  const deps = twoProviders();
  const acme = await ownerOfNewWorkspace(deps, ada);
  const other = await ownerOfNewWorkspace(deps, caio, "Other");

  await saveModelSettings(deps, acme.auth, { disabledProviders: ["openai"], disabledModels: [], defaultModelId: null });
  await saveModelSettings(deps, other.auth, { ...none, defaultModelId: "test-small" });
  await saveModelSettings(deps, acme.auth, {
    disabledProviders: ["openai"],
    disabledModels: ["test-small"],
    defaultModelId: "test-large",
  });

  expect(await listAllowedModels(deps, acme.auth)).toEqual({
    models: [{ id: "test-large", name: "Test large", provider: "test" }],
    defaultModelId: "test-large",
  });
  expect(await listAllowedModels(deps, other.auth)).toEqual({
    models: [
      { id: "test-small", name: "Test small", provider: "test" },
      { id: "test-large", name: "Test large", provider: "test" },
      { id: "other-1", name: "Other one", provider: "openai" },
    ],
    defaultModelId: "test-small",
  });
});

// fails if: Manage shows a provider of the catalog by its id rather than its name
it("names the providers of the catalog", async () => {
  const deps = makeTestDeps({
    modelProviders: [
      new FakeModelProvider([{ id: "gpt-5", name: "GPT-5", provider: "openai" }]),
      new FakeModelProvider([{ id: "gpt-5.5", name: "GPT-5.5", provider: "openai-codex" }]),
      new FakeModelProvider([{ id: "claude", name: "Claude", provider: "anthropic" }]),
      new FakeModelProvider([{ id: "deepseek-flash", name: "DeepSeek V4.1 Flash", provider: "deepseek" }]),
    ],
  });
  const owner = await ownerOfNewWorkspace(deps, ada);

  const settings = await getModelSettings(deps, owner.auth);

  expect(settings.ok && settings.value.providers.map((provider) => provider.name)).toEqual([
    "OpenAI",
    "OpenAI (subscription)",
    "Anthropic",
    "DeepSeek",
  ]);
});

// fails if: a provider the LLM gateway offers no model of disappears from Manage instead of saying it is not
// configured, or a provider with models reads as not configured (#1225)
it("a provider without models in the gateway shows why, beside those that are ready", async () => {
  const deps = makeTestDeps({
    modelProviders: [
      new FakeModelProvider(
        [{ id: "gpt-6-luna", name: "GPT-6 Luna", provider: "openai" }],
        [
          { provider: "openai", status: "ready" },
          { provider: "anthropic", status: "not_configured" },
          { provider: "deepseek", status: "unreachable" },
        ],
      ),
      new FakeModelProvider([
        { id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6 (subscription)", provider: "anthropic" },
      ]),
    ],
  });
  const owner = await ownerOfNewWorkspace(deps, ada);

  const settings = await getModelSettings(deps, owner.auth);

  expect(
    settings.ok &&
      settings.value.providers.map((provider) => [provider.id, provider.status, provider.models.map((m) => m.id)]),
  ).toEqual([
    ["openai", "ready", ["gpt-6-luna"]],
    ["anthropic", "ready", ["claude-sonnet-4-6"]],
    ["deepseek", "unreachable", []],
  ]);
});

// fails if: saving while the gateway leaves a model out erases the workspace's choice of it, so a model switched off
// comes back on, or a chosen default is lost, once the gateway lists it again (#1225, review)
it("a save keeps the choice of the models the catalog leaves out for now", async () => {
  let listed = [
    { id: "gpt-6-luna", name: "GPT-6 Luna", provider: "openai" },
    { id: "gpt-6-sol", name: "GPT-6 Sol", provider: "openai" },
    { id: "deepseek-flash", name: "DeepSeek V4.1 Flash", provider: "deepseek" },
  ];
  const deps = makeTestDeps({ modelProviders: [{ listModels: async () => listed.map((model) => ({ ...model })) }] });
  const owner = await ownerOfNewWorkspace(deps, ada);
  const saved = await saveModelSettings(deps, owner.auth, {
    disabledProviders: ["deepseek"],
    disabledModels: ["gpt-6-sol"],
    defaultModelId: "gpt-6-luna",
  });
  expect(saved.ok).toBe(true);

  const all = listed;
  listed = [{ id: "gpt-6-sol", name: "GPT-6 Sol", provider: "openai" }];
  // What the page sends for what it shows: GPT-6 Sol still off, nothing else, and no default it could show.
  const again = await saveModelSettings(deps, owner.auth, {
    disabledProviders: [],
    disabledModels: ["gpt-6-sol"],
    defaultModelId: null,
  });
  expect(again.ok).toBe(true);
  listed = all;

  const settings = await getModelSettings(deps, owner.auth);
  expect(
    settings.ok && [
      settings.value.providers.map((provider) => [provider.id, provider.enabled]),
      settings.value.defaultModelId,
      settings.value.defaultModelChosen,
    ],
  ).toEqual([
    [
      ["openai", true],
      ["deepseek", false],
    ],
    "gpt-6-luna",
    true,
  ]);
});

// fails if: an Owner cannot switch off a provider the gateway has no model of yet, which Manage shows with a switch
it("an Owner may switch off a provider that is not configured yet", async () => {
  const deps = makeTestDeps({
    modelProviders: [
      new FakeModelProvider(
        [{ id: "gpt-6-luna", name: "GPT-6 Luna", provider: "openai" }],
        [
          { provider: "openai", status: "ready" },
          { provider: "deepseek", status: "not_configured" },
        ],
      ),
    ],
  });
  const owner = await ownerOfNewWorkspace(deps, ada);

  const saved = await saveModelSettings(deps, owner.auth, { ...none, disabledProviders: ["deepseek"] });

  expect(saved.ok && saved.value.providers.map((provider) => [provider.id, provider.enabled])).toEqual([
    ["openai", true],
    ["deepseek", false],
  ]);
});

// fails if: a model the gateway lists again between the page's reading and its save, which the page never showed, has
// its saved choice erased by that save (#1225, review round 2)
it("a save keeps the choice of the models the page did not show, even when the catalog lists them by then", async () => {
  const luna = { id: "gpt-6-luna", name: "GPT-6 Luna", provider: "openai" };
  const sol = { id: "gpt-6-sol", name: "GPT-6 Sol", provider: "openai" };
  let listed = [luna, sol];
  const deps = makeTestDeps({ modelProviders: [{ listModels: async () => listed.map((model) => ({ ...model })) }] });
  const owner = await ownerOfNewWorkspace(deps, ada);
  const first = await saveModelSettings(deps, owner.auth, { ...none, disabledModels: ["gpt-6-sol"] });
  expect(first.ok).toBe(true);
  listed = [luna];
  const shown = await getModelSettings(deps, owner.auth);
  expect(shown.ok && shown.value.providers.flatMap((provider) => provider.models.map((model) => model.id))).toEqual([
    "gpt-6-luna",
  ]);
  listed = [luna, sol];

  const saved = await saveModelSettings(deps, owner.auth, {
    ...none,
    defaultModelId: "gpt-6-luna",
    shown: { providers: ["openai"], models: ["gpt-6-luna"] },
  });

  expect(
    saved.ok && saved.value.providers.flatMap((provider) => provider.models.map((model) => [model.id, model.enabled])),
  ).toEqual([
    ["gpt-6-luna", true],
    ["gpt-6-sol", false],
  ]);
});

/** #1286: the OpenAI models of the platform's catalog, as the LLM gateway lists them on staging. */
const GATEWAY_OPENAI = [
  { id: "gpt-6.2-astra", name: "GPT-6.2 Astra", provider: "openai" },
  { id: "gpt-6.2-sol", name: "GPT-6.2 Sol", provider: "openai" },
  { id: "gpt-6.1-terra", name: "GPT-6.1 Terra", provider: "openai" },
  { id: "gpt-6.1-sol", name: "GPT-6.1 Sol", provider: "openai" },
  { id: "gpt-6-astra", name: "GPT-6 Astra", provider: "openai" },
  { id: "gpt-6-sol", name: "GPT-6 Sol", provider: "openai" },
  { id: "gpt-6-luna", name: "GPT-6 Luna", provider: "openai" },
];

/** #1286: the sources as the API joins them: the gateway's catalog, with only OpenAI configured, as one source. */
const platformCatalog = () =>
  makeTestDeps({
    modelProviders: [
      catalogSource([
        new FakeModelProvider(GATEWAY_OPENAI, [
          { provider: "openai", status: "ready" },
          { provider: "anthropic", status: "not_configured" },
          { provider: "deepseek", status: "not_configured" },
        ]),
      ]),
    ],
  });

// fails if: the offer of a workspace without a choice of its own depends on the workspace, an OpenAI model the gateway
// serves is left out, or a provider the gateway does not serve yet disappears instead of reading as not configured
// once the sources are joined as the API joins them (#1286)
it("two workspaces without a choice of their own get the same offer, the platform's catalog", async () => {
  const deps = platformCatalog();
  const acme = await ownerOfNewWorkspace(deps, ada);
  const other = await ownerOfNewWorkspace(deps, caio, "Other");

  const [first, second] = await Promise.all([getModelSettings(deps, acme.auth), getModelSettings(deps, other.auth)]);

  const offer = (settings: typeof first) =>
    settings.ok &&
    settings.value.providers.map((provider) => [
      provider.name,
      provider.status,
      provider.models.filter((model) => model.enabled).map((model) => model.id),
    ]);
  expect(offer(first)).toEqual([
    ["OpenAI", "ready", GATEWAY_OPENAI.map((model) => model.id)],
    ["Anthropic", "not_configured", []],
    ["DeepSeek", "not_configured", []],
  ]);
  expect(offer(second)).toEqual(offer(first));
  expect(await listAllowedModels(deps, other.auth)).toEqual(await listAllowedModels(deps, acme.auth));
});
