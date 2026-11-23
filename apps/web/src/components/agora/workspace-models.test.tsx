import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { WorkspaceModels } from "./workspace-models.tsx";

// #950: Manage → Models, where an Owner switches providers and models off and picks the default of a new agent.

const settings = (
  overrides: {
    openai?: boolean;
    mini?: boolean;
    anthropic?: boolean;
    deepseek?: "not_configured" | "unreachable";
    defaultModelId?: string | null;
    defaultModelChosen?: boolean;
  } = {},
) => ({
  providers: [
    {
      id: "openai",
      name: "OpenAI",
      enabled: overrides.openai ?? true,
      status: "ready",
      models: [
        { id: "gpt-5", name: "GPT-5", enabled: true },
        { id: "gpt-5-mini", name: "GPT-5 mini", enabled: overrides.mini ?? true },
      ],
    },
    {
      id: "anthropic",
      name: "Anthropic",
      enabled: overrides.anthropic ?? true,
      status: "ready",
      models: [{ id: "claude", name: "Claude", enabled: true }],
    },
    ...(overrides.deepseek === undefined
      ? []
      : [{ id: "deepseek", name: "DeepSeek", enabled: true, status: overrides.deepseek, models: [] }]),
  ],
  defaultModelId: overrides.defaultModelId ?? null,
  // A default given is the Owner's unless said otherwise (#1155).
  defaultModelChosen: overrides.defaultModelChosen ?? overrides.defaultModelId !== undefined,
});

// #1166: the subscription section is its own test's; here the workspace has none (the feature off).
const noSubscription = {
  "/api/models/subscriptions/openai-codex": {
    status: 404,
    body: { type: "about:blank", title: "Not found", status: 404, code: "not_found" },
  },
};

function renderModels(routes: Parameters<typeof fakeApiFetch>[0]) {
  const api = fakeApiFetch({ ...noSubscription, ...routes });
  let signedOut = 0;
  render(
    <WorkspaceModels
      client={createApiClient({ fetch: api.fetch })}
      workspaceName="Acme"
      failureText={(failure) => `Failed: ${failure}`}
      onSignedOut={() => signedOut++}
    />,
  );
  return { ...api, signedOut: () => signedOut };
}

// What the page showed of `settings()`, which every save sends (#1225).
const SHOWN = { providers: ["openai", "anthropic"], models: ["gpt-5", "gpt-5-mini", "claude"] };

const provider = (name: string) => screen.getByRole("region", { name });

/** #1286: opens every provider's models, which the page shows as a sentence until the Owner chooses them. */
async function openModels() {
  for (const button of await screen.findAllByRole("button", { name: /^Choose .+ models$/ })) fireEvent.click(button);
}

// fails if: the page leaves out a provider or a model, or shows one on that is off
it("lists each provider with its models and their switches", async () => {
  renderModels({ "/api/models": { status: 200, body: settings({ mini: false, defaultModelId: "gpt-5" }) } });

  await openModels();
  expect(await screen.findByRole("switch", { name: "OpenAI" })).toBeChecked();
  expect(screen.getByRole("switch", { name: "OpenAI" })).toBeEnabled();
  expect(screen.getByRole("combobox", { name: "Default model for new agents" })).toBeEnabled();
  expect(
    screen.getByText(
      "The providers and models agents in Acme can use. An agent keeps a model switched off until someone edits it.",
    ),
  ).toBeVisible();
  expect(within(provider("OpenAI")).getByText("1 of 2 models on")).toBeVisible();
  expect(within(provider("Anthropic")).getByText("1 of 1 models on")).toBeVisible();
  expect(within(provider("OpenAI")).getByRole("switch", { name: "GPT-5" })).toBeChecked();
  expect(within(provider("OpenAI")).getByRole("switch", { name: "GPT-5 mini" })).not.toBeChecked();
  expect(within(provider("Anthropic")).getByRole("switch", { name: "Claude" })).toBeChecked();
  // The state a screen reader announces, on a control the keyboard reaches and toggles (Space, Enter).
  expect(screen.getByRole("switch", { name: "GPT-5" })).toHaveAttribute("aria-checked", "true");
  expect(screen.getByRole("switch", { name: "GPT-5 mini" })).toHaveAttribute("aria-checked", "false");
  expect(screen.getByRole("switch", { name: "GPT-5 mini" }).tagName).toBe("BUTTON");
  expect(screen.getByRole("combobox", { name: "Default model for new agents" })).toHaveValue("gpt-5");
  // Only the models on can be the default; Automatic gives the choice back to the catalog (#1155).
  expect(
    within(screen.getByRole("combobox", { name: "Default model for new agents" }))
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["Automatic", "GPT-5", "Claude"]);
});

// fails if: switching a model off does not save the whole choice, or the page does not show what the API kept
it("switching a model off saves it and shows it off", async () => {
  const api = renderModels({
    "/api/models": { status: 200, body: settings() },
    "PUT /api/models": { status: 200, body: settings({ mini: false }) },
  });

  await openModels();
  fireEvent.click(await screen.findByRole("switch", { name: "GPT-5 mini" }));

  await waitFor(() => expect(screen.getByRole("switch", { name: "GPT-5 mini" })).not.toBeChecked());
  expect(screen.getByRole("switch", { name: "GPT-5 mini" })).toHaveAttribute("aria-checked", "false");
  expect(api.bodies).toEqual([
    { disabledProviders: [], disabledModels: ["gpt-5-mini"], defaultModelId: null, shown: SHOWN },
  ]);
});

// fails if: a provider switched off leaves its models switchable, or switching it off keeps it as the default's
it("switching the default's provider off leaves the default to the API and greys its models out", async () => {
  const api = renderModels({
    "/api/models": { status: 200, body: settings({ defaultModelId: "claude" }) },
    // #1155: the API gives the workspace its next default, the first model on.
    "PUT /api/models": {
      status: 200,
      body: settings({ anthropic: false, defaultModelId: "gpt-5", defaultModelChosen: false }),
    },
  });

  await openModels();
  fireEvent.click(await screen.findByRole("switch", { name: "Anthropic" }));

  await waitFor(() => expect(screen.getByRole("switch", { name: "Anthropic" })).not.toBeChecked());
  expect(screen.getByRole("switch", { name: "Anthropic" })).toHaveAttribute("aria-checked", "false");
  expect(api.bodies).toEqual([
    { disabledProviders: ["anthropic"], disabledModels: [], defaultModelId: null, shown: SHOWN },
  ]);
  expect(within(provider("Anthropic")).getByRole("switch", { name: "Claude" })).toBeDisabled();
  expect(within(provider("Anthropic")).getByText("Off: agents can't choose its models")).toBeVisible();
  const choices = within(screen.getByRole("combobox", { name: "Default model for new agents" })).getAllByRole("option");
  expect(choices.map((option) => option.textContent)).toEqual(["Automatic (GPT-5)", "GPT-5", "GPT-5 mini"]);
  expect(screen.getByRole("combobox", { name: "Default model for new agents" })).toHaveValue("");
  // Saved: the switches can be used again.
  expect(screen.getByRole("switch", { name: "OpenAI" })).toBeEnabled();
});

// fails if: choosing the default does not save it with what is switched off
it("choosing the default saves it", async () => {
  const api = renderModels({
    "/api/models": { status: 200, body: settings({ mini: false }) },
    "PUT /api/models": { status: 200, body: settings({ mini: false, defaultModelId: "claude" }) },
  });

  fireEvent.change(await screen.findByRole("combobox", { name: "Default model for new agents" }), {
    target: { value: "claude" },
  });

  await waitFor(() => expect(api.bodies).toHaveLength(1));
  expect(api.bodies[0]).toEqual({
    disabledProviders: [],
    disabledModels: ["gpt-5-mini"],
    defaultModelId: "claude",
    shown: SHOWN,
  });
  await waitFor(() =>
    expect(screen.getByRole("combobox", { name: "Default model for new agents" })).toHaveValue("claude"),
  );
});

// fails if: a refused save is silent, or the switch shows the change the API did not keep
it("a refused save says why and keeps the switches as they were", async () => {
  renderModels({
    "/api/models": { status: 200, body: settings() },
    "PUT /api/models": {
      status: 400,
      body: {
        type: "about:blank",
        title: "The default model is switched off",
        status: 400,
        code: "default_model_not_allowed",
        detail: "Choose a default model that is on.",
      },
    },
  });

  await openModels();
  fireEvent.click(await screen.findByRole("switch", { name: "GPT-5" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("Choose a default model that is on.");
  expect(screen.getByRole("switch", { name: "GPT-5" })).toHaveAttribute("aria-checked", "true");
});

// fails if: a failed reading is not said, or Try again does not read again
it("a failed reading says so and reads again on Try again", async () => {
  renderModels({
    "/api/models": [new Error("offline"), { status: 200, body: settings() }],
  });

  expect(await screen.findByRole("alert")).toHaveTextContent("Failed: unreachable");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));

  expect(await screen.findByRole("switch", { name: "OpenAI" })).toBeChecked();
});

// fails if: a session that ended leaves the person on the page
it("an ended session signs the person out", async () => {
  const api = renderModels({ "/api/models": { status: 401, body: {} } });

  await waitFor(() => expect(api.signedOut()).toBe(1));
});

// fails if: the controls can be used again while a save is on its way
it("the controls wait for the answer to a save", async () => {
  const answer = Promise.withResolvers<{ status: number; body: unknown }>();
  const api = renderModels({
    "/api/models": { status: 200, body: settings({ defaultModelId: "gpt-5" }) },
    "PUT /api/models": answer.promise,
  });

  await openModels();
  fireEvent.change(await screen.findByRole("combobox", { name: "Default model for new agents" }), {
    target: { value: "claude" },
  });

  await waitFor(() =>
    expect(api.bodies).toEqual([{ disabledProviders: [], disabledModels: [], defaultModelId: "claude", shown: SHOWN }]),
  );
  expect(screen.getByRole("switch", { name: "GPT-5" })).toBeDisabled();
  expect(screen.getByRole("combobox", { name: "Default model for new agents" })).toBeDisabled();
  answer.resolve({ status: 200, body: settings({ defaultModelId: "claude" }) });
  await waitFor(() => expect(screen.getByRole("switch", { name: "GPT-5" })).toBeEnabled());
});

// fails if: a default the Owner did not choose is shown as theirs, or a switch sends it and pins it (#1155)
it("without the Owner's choice the default shows as Automatic, and a switch sends none", async () => {
  const api = renderModels({
    "/api/models": { status: 200, body: settings({ defaultModelId: "gpt-5", defaultModelChosen: false }) },
    "PUT /api/models": {
      status: 200,
      body: settings({ mini: false, defaultModelId: "gpt-5", defaultModelChosen: false }),
    },
  });

  await openModels();
  const select = await screen.findByRole("combobox", { name: "Default model for new agents" });
  expect(select).toHaveValue("");
  expect(
    within(select)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["Automatic (GPT-5)", "GPT-5", "GPT-5 mini", "Claude"]);
  fireEvent.click(screen.getByRole("switch", { name: "GPT-5 mini" }));

  await waitFor(() =>
    expect(api.bodies).toEqual([
      { disabledProviders: [], disabledModels: ["gpt-5-mini"], defaultModelId: null, shown: SHOWN },
    ]),
  );
});

// fails if: the model Automatic names cannot be chosen as the Owner's, or Automatic does not give the choice back
it("choosing the model Automatic names records it, and choosing Automatic clears the choice", async () => {
  const api = renderModels({
    "/api/models": { status: 200, body: settings({ defaultModelId: "gpt-5", defaultModelChosen: false }) },
    "PUT /api/models": [
      { status: 200, body: settings({ defaultModelId: "gpt-5" }) },
      { status: 200, body: settings({ defaultModelId: "gpt-5", defaultModelChosen: false }) },
    ],
  });
  const select = await screen.findByRole("combobox", { name: "Default model for new agents" });

  fireEvent.change(select, { target: { value: "gpt-5" } });
  await waitFor(() => expect(select).toHaveValue("gpt-5"));
  fireEvent.change(select, { target: { value: "" } });

  await waitFor(() => expect(api.bodies).toHaveLength(2));
  expect(api.bodies).toEqual([
    { disabledProviders: [], disabledModels: [], defaultModelId: "gpt-5", shown: SHOWN },
    { disabledProviders: [], disabledModels: [], defaultModelId: null, shown: SHOWN },
  ]);
  await waitFor(() => expect(select).toHaveValue(""));
});

// fails if: No default is offered while a model is on, or missing when none is (#1155)
it("No default shows only when no model is on", async () => {
  renderModels({
    "/api/models": { status: 200, body: settings({ openai: false, anthropic: false }) },
  });

  const select = await screen.findByRole("combobox", { name: "Default model for new agents" });

  expect(
    within(select)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["No default"]);
  expect(select).toHaveValue("");
});

// fails if: an error stays after a save that worked, or a save the API never got says nothing
it("a save that did not reach the API says so, and the next one that works clears it", async () => {
  renderModels({
    "/api/models": { status: 200, body: settings() },
    "PUT /api/models": [new Error("offline"), { status: 200, body: settings({ mini: false }) }],
  });

  await openModels();
  fireEvent.click(await screen.findByRole("switch", { name: "GPT-5 mini" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Failed: unreachable");
  fireEvent.click(screen.getByRole("switch", { name: "GPT-5 mini" }));

  await waitFor(() => expect(screen.getByRole("switch", { name: "GPT-5 mini" })).not.toBeChecked());
  expect(screen.queryByRole("alert")).toBeNull();
});

// fails if: a session that ended while saving leaves the person on the page
it("a save answered 401 signs the person out", async () => {
  const api = renderModels({
    "/api/models": { status: 200, body: settings() },
    "PUT /api/models": { status: 401, body: {} },
  });

  await openModels();
  fireEvent.click(await screen.findByRole("switch", { name: "Claude" }));

  await waitFor(() => expect(api.signedOut()).toBe(1));
  expect(screen.queryByRole("alert")).toBeNull();
});

// fails if: a provider the LLM gateway has no model of disappears or reads as ready, or one that is ready does not say
// so (#1225)
it("each provider says whether it is ready, not configured in the LLM gateway, or the gateway did not answer", async () => {
  renderModels({ "/api/models": { status: 200, body: settings({ deepseek: "not_configured" }) } });

  expect(within(await screen.findByRole("region", { name: "OpenAI" })).getByText("Ready")).toBeVisible();
  expect(within(provider("DeepSeek")).getByText("Not configured in the LLM gateway")).toBeVisible();
  expect(within(provider("DeepSeek")).queryByRole("listitem")).toBeNull();
  expect(within(provider("DeepSeek")).queryByText("Ready")).toBeNull();
});

it("a provider whose gateway did not answer says so", async () => {
  renderModels({ "/api/models": { status: 200, body: settings({ deepseek: "unreachable" }) } });

  expect(
    within(await screen.findByRole("region", { name: "DeepSeek" })).getByText("The LLM gateway did not answer"),
  ).toBeVisible();
});

// fails if: the search does not narrow the models by name, hides a provider's own switch when its name matches, or
// leaves providers with no match on the page (#1225)
it("the search narrows the providers and their models to those whose name matches", async () => {
  renderModels({ "/api/models": { status: 200, body: settings() } });
  const search = await screen.findByRole("searchbox", { name: "Search models" });

  fireEvent.change(search, { target: { value: "mini" } });

  expect(
    within(provider("OpenAI"))
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["GPT-5 mini"]);
  expect(screen.queryByRole("region", { name: "Anthropic" })).toBeNull();

  fireEvent.change(search, { target: { value: "anthropic" } });

  expect(within(provider("Anthropic")).getByRole("switch", { name: "Claude" })).toBeVisible();
  expect(screen.queryByRole("region", { name: "OpenAI" })).toBeNull();

  fireEvent.change(search, { target: { value: "nothing like it" } });

  expect(screen.getByText("No provider or model matches “nothing like it”.")).toBeVisible();
});

// fails if: the page sends the API of before #1225, which has no provider status, a field its body refuses, so no
// save goes through while the API and the web roll out (review of #1225)
it("against an API of before #1225, a save sends only the choice", async () => {
  const before = settings();
  const old = { ...before, providers: before.providers.map(({ status: _status, ...provider }) => provider) };
  const api = renderModels({ "/api/models": { status: 200, body: old } });

  await openModels();
  fireEvent.click(await screen.findByRole("switch", { name: "GPT-5 mini" }));

  await waitFor(() =>
    expect(api.bodies).toEqual([{ disabledProviders: [], disabledModels: ["gpt-5-mini"], defaultModelId: null }]),
  );
  expect(within(provider("OpenAI")).getByText("Ready")).toBeVisible();
});

// fails if: a provider's row lacks its logo, its alternative text or its models as a sentence, or a provider the
// gateway does not serve yet loses its row (#1286)
it("shows one row per provider with its logo, name and models in a sentence", async () => {
  renderModels({
    "/api/models": {
      status: 200,
      body: {
        providers: [
          {
            id: "openai",
            name: "OpenAI",
            enabled: true,
            status: "ready",
            models: [
              { id: "gpt-6.2-astra", name: "GPT-6.2 Astra", enabled: true },
              { id: "gpt-6.2-sol", name: "GPT-6.2 Sol", enabled: true },
              { id: "gpt-6-luna", name: "GPT-6 Luna", enabled: true },
            ],
          },
          { id: "anthropic", name: "Anthropic", enabled: true, status: "not_configured", models: [] },
          { id: "deepseek", name: "DeepSeek", enabled: true, status: "not_configured", models: [] },
        ],
        defaultModelId: "gpt-6-luna",
        defaultModelChosen: false,
      },
    },
  });

  expect(await screen.findByText("GPT-6.2 Astra, GPT-6.2 Sol and GPT-6 Luna")).toBeVisible();
  expect(within(provider("OpenAI")).getByRole("img", { name: "OpenAI logo" })).toHaveAttribute(
    "src",
    "/assets/providers/openai.svg",
  );
  for (const [name, logo] of [
    ["Anthropic", "anthropic"],
    ["DeepSeek", "deepseek"],
  ] as const) {
    expect(within(provider(name)).getByRole("img", { name: `${name} logo` })).toHaveAttribute(
      "src",
      `/assets/providers/${logo}.svg`,
    );
    expect(within(provider(name)).getByText("Not configured")).toBeVisible();
    expect(within(provider(name)).getByText("Not configured in the LLM gateway")).toBeVisible();
    expect(within(provider(name)).queryByRole("button", { name: /^Choose/ })).toBeNull();
  }
  // Every logo is a local file: nothing loads from elsewhere.
  for (const image of screen.getAllByRole("img")) expect(image.getAttribute("src")).toMatch(/^\/assets\/providers\//);
  // The models' switches are a click away, and close again.
  expect(screen.queryByRole("switch", { name: "GPT-6 Luna" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Choose OpenAI models" }));
  expect(screen.getByRole("button", { name: "Choose OpenAI models" })).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("switch", { name: "GPT-6 Luna" })).toBeChecked();
  fireEvent.click(screen.getByRole("button", { name: "Choose OpenAI models" }));
  expect(screen.queryByRole("switch", { name: "GPT-6 Luna" })).toBeNull();
});

// fails if: the page does not say which models run on the workspace's subscription, directly with OpenAI (#1286)
it("the subscription's row says its models run on the subscription, directly with OpenAI", async () => {
  renderModels({
    "/api/models": {
      status: 200,
      body: {
        providers: [
          {
            id: "openai-codex",
            name: "OpenAI (subscription)",
            enabled: true,
            status: "ready",
            models: [{ id: "gpt-6-luna", name: "GPT-6 Luna (subscription)", enabled: true }],
          },
        ],
        defaultModelId: "gpt-6-luna",
        defaultModelChosen: false,
      },
    },
  });

  const row = await screen.findByRole("region", { name: "OpenAI (subscription)" });
  expect(within(row).getByText("GPT-6 Luna (subscription)")).toBeVisible();
  expect(within(row).getByText("Runs on the workspace's ChatGPT subscription, directly with OpenAI.")).toBeVisible();
  expect(within(row).getByRole("img", { name: "OpenAI logo" })).toBeVisible();
});

// fails if: a workspace whose catalog has no provider gets a blank page, or the reading is not announced (#1286)
it("says when there is no provider, and announces the reading", async () => {
  const answer = Promise.withResolvers<{ status: number; body: unknown }>();
  renderModels({ "/api/models": answer.promise });

  expect(await screen.findByRole("status", { name: "Loading models" })).toBeInTheDocument();
  answer.resolve({ status: 200, body: { providers: [], defaultModelId: null, defaultModelChosen: false } });

  expect(await screen.findByText("No model providers yet.")).toBeVisible();
});

// fails if: during a search the Choose button stays but cannot close the models the search shows, or the Owner's own
// open or closed is lost once the search is cleared (#1286, review)
it("a search shows the matching models without the Choose button, and clearing it brings the row back as it was", async () => {
  renderModels({ "/api/models": { status: 200, body: settings() } });
  await screen.findByRole("button", { name: "Choose OpenAI models" });

  fireEvent.change(screen.getByRole("searchbox", { name: "Search models" }), { target: { value: "mini" } });

  expect(screen.getByRole("switch", { name: "GPT-5 mini" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Choose OpenAI models" })).toBeNull();
  fireEvent.change(screen.getByRole("searchbox", { name: "Search models" }), { target: { value: "" } });
  expect(screen.queryByRole("switch", { name: "GPT-5 mini" })).toBeNull();
  expect(screen.getByRole("button", { name: "Choose OpenAI models" })).toHaveAttribute("aria-expanded", "false");
});
