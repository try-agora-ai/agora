import { expect, it } from "vitest";
import { FakeModelProvider } from "../../testing/fakes/model-provider.ts";
import { choiceOfVersion, defaultOf, listSupportedModels, modelOfChoice } from "./models.ts";

// fails if: the catalog offers the models of only one provider, or changes what a provider listed
it("offers the models of every provider, in the order of the providers", async () => {
  const first = new FakeModelProvider([{ id: "a-1", name: "A one", provider: "a" }]);
  const second = new FakeModelProvider([
    { id: "b-1", name: "B one", provider: "b" },
    { id: "b-2", name: "B two", provider: "b" },
  ]);

  expect(await listSupportedModels({ modelProviders: [first, second] })).toEqual([
    { id: "a-1", name: "A one", provider: "a" },
    { id: "b-1", name: "B one", provider: "b" },
    { id: "b-2", name: "B two", provider: "b" },
  ]);
});

// fails if: a model the subscription covers is offered only one way (#1292), or both ways under one id
it("offers a model the subscription covers both by API key and by the subscription, each with its own id", async () => {
  const commercial = new FakeModelProvider([{ id: "gpt-6-luna", name: "GPT-6 Luna", provider: "openai" }]);
  const subscription = new FakeModelProvider([
    { id: "gpt-6-luna", name: "GPT-6 Luna (subscription)", provider: "openai-codex", access: "subscription" },
  ]);

  expect(await listSupportedModels({ modelProviders: [commercial, subscription] })).toEqual([
    { id: "gpt-6-luna", name: "GPT-6 Luna", provider: "openai" },
    { id: "subscription:gpt-6-luna", name: "GPT-6 Luna (subscription)", provider: "openai-codex" },
  ]);
});

// fails if: the choice's id is not split into the provider's id and the access, or a plain id reads as the subscription
it.each([
  ["gpt-6-luna", { model: "gpt-6-luna", modelAccess: "api" }],
  ["subscription:gpt-6-luna", { model: "gpt-6-luna", modelAccess: "subscription" }],
  ["subscription:claude-sonnet-4-6", { model: "claude-sonnet-4-6", modelAccess: "subscription" }],
])("reads the choice %s as the model and how it is reached", (choice, expected) => {
  expect(modelOfChoice(choice)).toEqual(expected);
});

// fails if: a version from before #1292 shows as the API key in a workspace whose subscription runs it, or the other way
it.each([
  [{ model: "gpt-6-luna", modelAccess: "api" }, true, "gpt-6-luna"],
  [{ model: "gpt-6-luna", modelAccess: "subscription" }, true, "subscription:gpt-6-luna"],
  // Review of #1292: a workspace that lost the subscription runs it by the API key, and shows so.
  [{ model: "gpt-6-luna", modelAccess: "subscription" }, false, "gpt-6-luna"],
  [{ model: "gpt-6-luna", modelAccess: null }, true, "subscription:gpt-6-luna"],
  [{ model: "gpt-6-luna", modelAccess: null }, false, "gpt-6-luna"],
] as const)("names the version %o the choice it runs as (subscription listed: %s)", (version, listed, expected) => {
  const catalog = listed
    ? [{ id: "subscription:gpt-6-luna", name: "GPT-6 Luna (subscription)", provider: "openai-codex" }]
    : [];
  expect(choiceOfVersion(version, catalog)).toBe(expected);
});

// fails if: a new agent starts on GPT-6 Luna by the subscription while the API key offers it (#1292), or on another
// model while only the subscription does
it.each([
  [["gpt-6-luna", "subscription:gpt-6-luna"], "gpt-6-luna"],
  [["subscription:gpt-6-luna", "gpt-6-luna"], "gpt-6-luna"],
  [["gpt-6-sol", "subscription:gpt-6-luna"], "subscription:gpt-6-luna"],
])("starts a new agent on GPT-6 Luna by API key first (%o)", (ids, expected) => {
  const catalog = ids.map((id) => ({ id, name: id, provider: "openai" }));
  expect(defaultOf(catalog, { disabledProviders: [], disabledModels: [], defaultModel: null })).toBe(expected);
});
