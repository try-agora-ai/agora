import type { AgentResponse } from "@agora/contracts";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { NO_ROOMS, ROOM_A, renderApp, SIGNED_IN, USER, WORKSPACE } from "@/testing/render-app.tsx";

// #431: the editor of an agent is a page, as the builder of the Dust (ADR-0079): the form on the left, the agent's
// summary on the right, and "Review changes" before saving an agent that exists.

const MODELS = {
  status: 200,
  body: {
    models: [
      { id: "gpt-5", name: "GPT-5", provider: "openai" },
      { id: "gpt-5-mini", name: "GPT-5 mini", provider: "openai" },
    ],
  },
};
const ADA = { id: USER.id, name: USER.name };
const ATLAS: AgentResponse = {
  id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1",
  name: "Atlas",
  description: "Summarizes the Room",
  instructions: "Be brief.",
  model: { id: "gpt-5", name: "GPT-5" },
  reasoningLevel: "low",
  version: 3,
  archived: false,
  createdBy: ADA,
  editedBy: ADA,
  editReason: null,
  canManage: true,
  tools: [],
  skills: [],
  collections: [],
  hiddenCollectionCount: 0,
};
const LINEAR = {
  id: "tool_0199e5c2-7f3a-7b4c-8d5e-6f708192a8c1",
  name: "Linear",
  serverUrl: "https://mcp.linear.app/mcp",
  audience: null,
};
const catalog = (agents: AgentResponse[], canCreate = true) => ({ status: 200, body: { agents, canCreate } });
const EDIT_PATH = `/library/agents/${ATLAS.id}/edit`;

function renderEditor(path: string, routes: Parameters<typeof renderApp>[0] = {}) {
  // The address the page opens at, so a test that stays reads it rather than the last test's.
  window.history.replaceState(null, "", path);
  return renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/agents": catalog([ATLAS]),
      "/api/agents/models": MODELS,
      "/api/agents/tools": { status: 200, body: { tools: [LINEAR] } },
      "/api/agents/skills": { status: 200, body: { skills: [] } },
      "/api/collections": { status: 200, body: { collections: [], canCreate: true } },
      "/api/library/data-sources": { status: 200, body: { dataSources: [] } },
      // ADR-0169: Edit shows who can talk to the agent; the whole workspace unless a test scripts another.
      [`/api/agents/${ATLAS.id}/talk-audience`]: {
        status: 200,
        body: { kind: "workspace", people: [], groups: [], canChange: true, choices: { people: [], groups: [] } },
      },
      // ADR-0168: an Owner's editor reads the agent's level on each of its Tools.
      [`/api/library/tools/access?agentId=${ATLAS.id}`]: { status: 200, body: { items: [] } },
      ...routes,
    },
    path,
  );
}

const field = (name: string) => screen.getByLabelText(name);
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const editor = () => screen.getByRole("form", { name: /^(Create new agent|Edit Atlas)$/ });

/** #740: adds capabilities through Add capabilities, marking each by name and adding them at once. */
async function addCapabilities(...names: string[]) {
  fireEvent.click(await within(editor()).findByRole("button", { name: "Add capabilities" }));
  const catalog = await screen.findByRole("dialog", { name: "Add capabilities" });
  for (const name of names) fireEvent.click(within(catalog).getByRole("button", { name }));
  fireEvent.click(within(catalog).getByRole("button", { name: `Add capabilities (${names.length})` }));
}

// fails if: a new agent is saved before its configuration is reviewed and explicitly confirmed
it("New agent requires a configuration review and explicit confirmation before creating it", async () => {
  const created: AgentResponse = { ...ATLAS, name: "Análise de Mercado", description: "Reads the market" };
  const { api } = renderEditor("/library/agents/new", { "POST /api/agents": { status: 201, body: created } });

  expect(await screen.findByRole("form", { name: "Create new agent" })).toBeVisible();
  expect(screen.queryByRole("dialog", { name: "Review changes" })).toBeNull();
  // #762: a new agent opens on Metis; Summary is beside it.
  expect(screen.getByRole("tab", { name: "Metis" })).toHaveAttribute("aria-selected", "true");
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Summary" }));
  const summary = within(screen.getByRole("tabpanel", { name: "Summary" })).getByRole("complementary", {
    name: "Agent summary",
  });
  expect(within(summary).getByText("Your agent")).toBeVisible();
  expect(within(summary).getByText("Not chosen")).toBeVisible();
  // #756: a new agent knows nothing yet: once read, the block is the empty one.
  const block = screen.getByRole("region", { name: "Capabilities and knowledge" });
  expect(await within(block).findByTestId("capabilities-logos")).toBeVisible();
  expect(within(block).queryByRole("list")).toBeNull();
  // ADR-0082: the knowledge is the agent's; the summary no longer says it uses the Room's Collections.
  expect(within(summary).getByText(/^In a Room, the agent answers when someone mentions it/)).toHaveTextContent(
    "In a Room, the agent answers when someone mentions it, with its own knowledge.",
  );
  expect(within(summary).queryByText(/Collections/)).toBeNull();
  expect(screen.getByText("People will mention this agent with @name.")).toBeVisible();

  expect(field("Description")).toHaveAccessibleDescription("Up to 160 characters.");
  type("Name", "  Análise de Mercado ");
  type("Description", "  Reads the market  ");
  type("Instructions", "  Compare the competitors.  ");
  await waitFor(() => expect(within(field("Model")).getByRole("option", { name: "GPT-5 mini" })).toBeInTheDocument());
  fireEvent.change(field("Model"), { target: { value: "gpt-5-mini" } });
  expect(within(summary).getByText("Análise de Mercado")).toBeVisible();
  expect(within(summary).getByText("Reads the market")).toBeVisible();
  expect(within(summary).getByText("GPT-5 mini")).toBeVisible();
  expect(within(summary).queryByText("Not chosen")).toBeNull();
  const reviewButton = within(editor()).getByRole("button", { name: "Review configuration" });
  reviewButton.focus();
  fireEvent.click(reviewButton);
  const review = await screen.findByRole("dialog", { name: "Review agent" });
  expect(api.bodies).toEqual([]);
  expect(review).toHaveAccessibleDescription("Confirm the configuration before making this agent available.");
  expect(
    within(review)
      .getAllByRole("term")
      .map((term) => term.textContent),
  ).toEqual(["Name", "Description", "Instructions", "Model", "Reasoning", "Tools", "Skills", "Knowledge"]);
  expect(
    within(review)
      .getAllByRole("definition")
      .map((value) => value.textContent),
  ).toEqual([
    "Análise de Mercado",
    "Reads the market",
    "Compare the competitors.",
    "GPT-5 mini",
    "Low",
    "None",
    "None",
    "None",
  ]);
  expect(within(review).getByText("Análise de Mercado")).toBeVisible();
  expect(within(review).getByText("Reads the market")).toBeVisible();
  expect(within(review).getByText("Compare the competitors.")).toBeVisible();
  expect(within(review).getByText("GPT-5 mini")).toBeVisible();
  expect(
    api.requests.filter((request) => request.startsWith("GET /api/agents/") && request.endsWith("/rooms")),
  ).toEqual([]);
  fireEvent.click(within(review).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(reviewButton).toHaveFocus());
  expect(field("Name")).toHaveValue("  Análise de Mercado ");
  expect(api.bodies).toEqual([]);
  fireEvent.click(within(editor()).getByRole("button", { name: "Review configuration" }));
  fireEvent.click(
    within(await screen.findByRole("dialog", { name: "Review agent" })).getByRole("button", { name: "Create agent" }),
  );

  // #649: the new agent stays in its editor, now saved, where Try it in a Room is offered.
  await waitFor(() => expect(window.location.pathname).toBe(EDIT_PATH));
  expect(screen.queryByRole("dialog", { name: "Review changes" })).toBeNull();
  expect(api.bodies).toEqual([
    {
      name: "Análise de Mercado",
      description: "Reads the market",
      instructions: "Compare the competitors.",
      model: "gpt-5-mini",
    },
  ]);
});

// fails if: an empty name and instructions, or a name the API would refuse, reach the API
it.each([
  { name: "", messages: ["Enter a name for the agent.", "Enter the instructions.", "Choose a model."] },
  { name: "At@las", messages: ["The name cannot contain @."] },
  { name: "a".repeat(31), messages: ["Use at most 30 characters."] },
])("New agent refuses the name '$name' on its field without calling the API", async ({ name, messages }) => {
  const { api } = renderEditor("/library/agents/new");
  await screen.findByRole("form", { name: "Create new agent" });

  type("Name", name);
  fireEvent.click(within(editor()).getByRole("button", { name: "Review configuration" }));

  for (const message of messages) expect(screen.getByText(message)).toBeVisible();
  expect(field("Name")).toHaveAttribute("aria-invalid", "true");
  expect(api.bodies).toEqual([]);
});

// fails if: a taken name refused by the API does not show on the name field, or the page loses what was typed
it("a name the API says is taken shows on the name field, and the page keeps the text", async () => {
  renderEditor("/library/agents/new", {
    "POST /api/agents": {
      status: 409,
      body: {
        type: "about:blank",
        title: "Name taken",
        status: 409,
        code: "agent_name_taken",
        detail: "name: Another agent in this workspace has this name.",
      },
    },
  });
  await screen.findByRole("form", { name: "Create new agent" });
  type("Name", "Atlas");
  type("Instructions", "Be brief.");
  await waitFor(() => expect(within(field("Model")).getByRole("option", { name: "GPT-5" })).toBeInTheDocument());
  fireEvent.change(field("Model"), { target: { value: "gpt-5" } });

  fireEvent.click(within(editor()).getByRole("button", { name: "Review configuration" }));

  fireEvent.click(
    within(await screen.findByRole("dialog", { name: "Review agent" })).getByRole("button", { name: "Create agent" }),
  );

  expect(await screen.findByText("Another agent in this workspace has this name.")).toBeVisible();
  await waitFor(() => expect(field("Name")).toHaveFocus());
  expect(field("Name")).toHaveAttribute("aria-invalid", "true");
  expect(field("Name")).toHaveValue("Atlas");
  expect(window.location.pathname).toBe("/library/agents/new");
});

// fails if: Save of an agent that exists skips the review, What changed lists a field that did not change or misses
// the Tools, or Who is affected names a Room the person is not a member of
it("Save of an agent that exists goes through Review changes, which lists only what changed and who is affected", async () => {
  const saved: AgentResponse = {
    ...ATLAS,
    name: "Atlas Prime",
    version: 4,
    tools: [{ id: LINEAR.id, name: "Linear" }],
  };
  const { api } = renderEditor(EDIT_PATH, {
    [`/api/agents/${ATLAS.id}/rooms`]: {
      status: 200,
      body: { rooms: [{ id: ROOM_A.id, name: "Product launch" }], otherRooms: 2 },
    },
    [`PUT /api/agents/${ATLAS.id}`]: { status: 200, body: saved },
  });

  expect(await screen.findByRole("heading", { level: 1, name: "Edit Atlas" })).toBeVisible();
  expect(field("Name")).toHaveValue("Atlas");
  expect(field("Instructions")).toHaveValue("Be brief.");
  expect(screen.getByText("Renaming updates how this agent appears in past messages.")).toBeVisible();
  expect(within(editor()).getByRole("button", { name: "Review changes" })).toBeDisabled();

  type("Name", "  Atlas Prime  ");
  await addCapabilities("Linear");
  fireEvent.click(within(editor()).getByRole("button", { name: "Review changes" }));

  const review = await screen.findByRole("dialog", { name: "Review changes" });
  expect(within(review).getByText("Saving creates version 4 of Atlas Prime.").textContent).toBe(
    "Saving creates version 4 of Atlas Prime.",
  );
  const changed = within(review).getByRole("list", { name: "What changed" });
  expect(
    within(changed)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["NameAtlas → Atlas Prime", "ToolsAdded: Linear"]);
  const affected = within(review).getByRole("region", { name: "Who is affected" });
  expect(await within(affected).findByText("Product launch")).toBeVisible();
  expect(within(affected).getByText("And 2 other Rooms you're not in.")).toBeVisible();
  expect(api.bodies).toEqual([]);

  fireEvent.click(within(review).getByRole("button", { name: "Save" }));

  await waitFor(() => expect(window.location.pathname).toBe("/library/agents"));
  expect(api.bodies).toEqual([
    {
      name: "Atlas Prime",
      description: "Summarizes the Room",
      instructions: "Be brief.",
      model: "gpt-5",
      toolIds: [LINEAR.id],
    },
  ]);
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

// fails if: cancelling the review saves, leaves the editor or throws away what was changed
it("cancelling Review changes goes back to the editor with everything kept", async () => {
  const { api } = renderEditor(EDIT_PATH, {
    [`/api/agents/${ATLAS.id}/rooms`]: { status: 200, body: { rooms: [], otherRooms: 0 } },
  });
  await screen.findByRole("heading", { level: 1, name: "Edit Atlas" });

  type("Instructions", "Answer in one sentence.");
  fireEvent.click(within(editor()).getByRole("button", { name: "Review changes" }));
  const review = await screen.findByRole("dialog", { name: "Review changes" });
  expect(await within(review).findByText("No Room includes this agent yet.")).toBeVisible();
  fireEvent.click(within(review).getByRole("button", { name: "Cancel" }));

  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Review changes" })).toBeNull());
  expect(field("Instructions")).toHaveValue("Answer in one sentence.");
  expect(window.location.pathname).toBe(EDIT_PATH);
  expect(api.bodies).toEqual([]);
});

// fails if: leaving the editor with changes, by its X or by Esc, throws them away without asking (#741)
it("leaving with changes asks first: Cancel stays, Discard leaves", async () => {
  const { api } = renderEditor(EDIT_PATH);
  await screen.findByRole("heading", { level: 1, name: "Edit Atlas" });
  expect(screen.queryByText("Unsaved changes")).toBeNull();
  type("Instructions", "Answer in one sentence.");
  expect(within(editor()).getByText("Unsaved changes")).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  let confirm = await screen.findByRole("alertdialog", { name: "Discard changes?" });
  fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(field("Instructions")).toHaveValue("Answer in one sentence.");

  fireEvent.keyDown(screen.getByRole("dialog", { name: "Edit Atlas" }), { key: "Escape" });
  confirm = await screen.findByRole("alertdialog", { name: "Discard changes?" });
  expect(window.location.pathname).toBe(EDIT_PATH);
  fireEvent.click(within(confirm).getByRole("button", { name: "Discard" }));

  await waitFor(() => expect(window.location.pathname).toBe("/library/agents"));
  expect(screen.queryByRole("dialog", { name: "Edit Atlas" })).toBeNull();
  expect(api.bodies).toEqual([]);
});

// fails if: the X or Esc of an editor without changes asks anything, or does not go back to Library → Agents (#741)
it.each([
  ["the X", () => fireEvent.click(screen.getByRole("button", { name: "Close" }))],
  ["Esc", () => fireEvent.keyDown(screen.getByRole("dialog", { name: "Edit Atlas" }), { key: "Escape" })],
])("without changes, %s closes the editor at once", async (_, close) => {
  renderEditor(EDIT_PATH);
  await screen.findByRole("heading", { level: 1, name: "Edit Atlas" });

  close();

  await waitFor(() => expect(window.location.pathname).toBe("/library/agents"));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
});

// fails if: an agent on a model the environment no longer offers is saved with it, or the page does not say why (#646)
it("an agent on a model no longer offered says so and reaches the review only once another is chosen", async () => {
  const { api } = renderEditor(EDIT_PATH, {
    "/api/agents": catalog([{ ...ATLAS, model: { id: "gpt-4.1", name: "gpt-4.1" } }]),
    [`/api/agents/${ATLAS.id}/rooms`]: { status: 200, body: { rooms: [], otherRooms: 0 } },
  });
  const warning = "gpt-4.1 isn't available in this workspace anymore. Choose another model.";
  expect(await screen.findByText(warning)).toBeVisible();
  expect(field("Model")).toHaveValue("gpt-4.1");
  expect(screen.getByRole("option", { name: "gpt-4.1 (unavailable)" })).toBeDisabled();

  type("Description", "Summarizes the Room daily");
  fireEvent.click(within(editor()).getByRole("button", { name: "Review changes" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(warning);
  expect(field("Model")).toHaveFocus();
  expect(screen.queryByRole("dialog", { name: "Review changes" })).toBeNull();

  fireEvent.change(field("Model"), { target: { value: "gpt-5-mini" } });
  expect(screen.queryByText(warning)).toBeNull();
  fireEvent.click(within(editor()).getByRole("button", { name: "Review changes" }));
  const review = await screen.findByRole("dialog", { name: "Review changes" });
  expect(within(review).getByText("gpt-4.1 → GPT-5 mini")).toBeVisible();
  expect(api.bodies).toEqual([]);
});

// fails if: opening the editor leaves the focus where the click was, so a keyboard or screen reader does not land on it
// fails if: an edit does not start on its title, nor on Summary
it("opening an agent to edit puts the focus on its title, with Summary open", async () => {
  renderEditor(EDIT_PATH);

  await screen.findByRole("form", { name: "Edit Atlas" });
  await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Edit Atlas" })).toHaveFocus());
  expect(screen.getByRole("tab", { name: "Summary" })).toHaveAttribute("aria-selected", "true");
});

// fails if: a new agent does not open on Metis, ready to write to it (#762)
it("opening New agent opens Metis, with the focus in its composer", async () => {
  renderEditor("/library/agents/new");

  await screen.findByRole("form", { name: "Create new agent" });
  expect(screen.getByRole("tab", { name: "Metis" })).toHaveAttribute("aria-selected", "true");
  await waitFor(() =>
    expect(
      within(screen.getByRole("region", { name: "Metis" })).getByRole("textbox", { name: "Message" }),
    ).toHaveFocus(),
  );
});

// fails if: From scratch opens on Metis, or leaves the focus off the form, where the person starts writing (#763)
it("opening New agent From scratch opens Summary, with the focus on the agent's name", async () => {
  renderEditor("/library/agents/new/scratch");

  const form = await screen.findByRole("form", { name: "Create new agent" });
  expect(screen.getByRole("tab", { name: "Summary" })).toHaveAttribute("aria-selected", "true");
  await waitFor(() => expect(within(form).getByLabelText("Name")).toHaveFocus());
});

// #950: fails if: a new agent does not start with the workspace's default model, or starting with it counts as a change
it("New agent starts with the workspace's default model, and leaving it untouched does not ask", async () => {
  renderEditor("/library/agents/new/scratch", {
    "/api/agents/models": { status: 200, body: { ...MODELS.body, defaultModelId: "gpt-5-mini" } },
  });
  await screen.findByRole("form", { name: "Create new agent" });

  await waitFor(() => expect(field("Model")).toHaveValue("gpt-5-mini"));
  fireEvent.click(within(editor()).getByRole("button", { name: "Cancel" }));

  await waitFor(() => expect(window.location.pathname).toBe("/library/agents"));
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

// #1155: fails if: a new agent saved without touching Model is created with another model than the workspace's default
it("New agent saved without touching Model is created with the workspace's default", async () => {
  const created: AgentResponse = { ...ATLAS, model: { id: "gpt-5-mini", name: "GPT-5 mini" } };
  const { api } = renderEditor("/library/agents/new/scratch", {
    "/api/agents/models": { status: 200, body: { ...MODELS.body, defaultModelId: "gpt-5-mini" } },
    "POST /api/agents": { status: 201, body: created },
  });
  await screen.findByRole("form", { name: "Create new agent" });
  await waitFor(() => expect(field("Model")).toHaveValue("gpt-5-mini"));

  type("Name", "Atlas");
  type("Description", "Summarizes the Room");
  type("Instructions", "Be brief.");
  fireEvent.click(within(editor()).getByRole("button", { name: "Review configuration" }));
  fireEvent.click(
    within(await screen.findByRole("dialog", { name: "Review agent" })).getByRole("button", { name: "Create agent" }),
  );

  await waitFor(() => expect(api.bodies).toHaveLength(1));
  expect(api.bodies[0]).toEqual({
    name: "Atlas",
    description: "Summarizes the Room",
    instructions: "Be brief.",
    model: "gpt-5-mini",
  });
});

// #950: fails if: an agent being edited is moved to the default model
it("editing an agent keeps its model, whatever the default", async () => {
  renderEditor(EDIT_PATH, {
    "/api/agents/models": { status: 200, body: { ...MODELS.body, defaultModelId: "gpt-5-mini" } },
  });
  await screen.findByRole("heading", { level: 1, name: "Edit Atlas" });

  await waitFor(() => expect(within(field("Model")).getByRole("option", { name: "GPT-5 mini" })).toBeInTheDocument());
  expect(field("Model")).toHaveValue("gpt-5");
});

// fails if: a space typed at the end of a field counts as a change, enabling Save for a version that changes nothing
it("spaces around a field are not a change: Save stays disabled and nothing is unsaved", async () => {
  renderEditor(EDIT_PATH);
  await screen.findByRole("heading", { level: 1, name: "Edit Atlas" });

  type("Name", "Atlas ");
  type("Instructions", " Be brief.\n");

  expect(within(editor()).getByRole("button", { name: "Review changes" })).toBeDisabled();
  expect(screen.queryByText("Unsaved changes")).toBeNull();
});

// fails if: a session that ended while Review changes reads the agent's Rooms leaves the person on the page
it("a 401 to the agent's Rooms in Review changes signs the person out", async () => {
  renderEditor(EDIT_PATH, {
    [`/api/agents/${ATLAS.id}/rooms`]: {
      status: 401,
      body: { type: "about:blank", title: "Sign in to continue", status: 401, code: "unauthorized" },
    },
  });
  await screen.findByRole("heading", { level: 1, name: "Edit Atlas" });

  type("Description", "Summarizes the Room daily");
  fireEvent.click(within(editor()).getByRole("button", { name: "Review changes" }));

  expect(await screen.findByRole("heading", { name: "Welcome to Agora" })).toBeVisible();
});

// fails if: leaving an untouched editor asks for confirmation
it("leaving without changes does not ask", async () => {
  renderEditor(EDIT_PATH);
  await screen.findByRole("heading", { level: 1, name: "Edit Atlas" });

  fireEvent.click(within(editor()).getByRole("button", { name: "Cancel" }));

  await waitFor(() => expect(window.location.pathname).toBe("/library/agents"));
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

// fails if: the editor says nothing while the agent is read, or names itself other than what it opens for (#741)
it.each([
  ["/library/agents/new", "Create new agent"],
  [EDIT_PATH, "Edit agent"],
])("while %s is read, the editor is %s with a placeholder", async (path, title) => {
  renderEditor(path, { "/api/agents": new Promise(() => undefined) });

  const dialog = await screen.findByRole("dialog", { name: title });
  expect(dialog.querySelector('[data-slot="skeleton"]')).not.toBeNull();
  expect(within(dialog).queryByRole("form")).toBeNull();
  expect(within(dialog).queryByRole("heading", { name: "Agent not found" })).toBeNull();
});

// fails if: a failed reading of the agent leaves the editor blank, or Try again does not open the agent (#741)
it("a failed reading of the agent says so in the editor, and Try again opens it", async () => {
  renderEditor(EDIT_PATH, {
    // The catalog under the editor, then the editor's reading, which fails, and its retry.
    "/api/agents": [
      catalog([ATLAS]),
      { status: 503, body: { type: "about:blank", title: "Unavailable", status: 503, code: "unavailable" } },
      catalog([ATLAS]),
    ],
  });

  const dialog = await screen.findByRole("dialog", { name: "Edit agent" });
  fireEvent.click(await within(dialog).findByRole("button", { name: "Try again" }));

  expect(await screen.findByRole("form", { name: "Edit Atlas" })).toBeVisible();
});

// fails if: the editor of an agent the person may not manage, or that does not exist, shows its fields or leaves no way
// back to the catalog
it.each([
  ["may not manage", catalog([{ ...ATLAS, canManage: false }])],
  ["does not exist", catalog([])],
])("the editor of an agent the person %s says it was not found", async (_, agents) => {
  renderEditor(EDIT_PATH, { "/api/agents": agents });

  expect(await screen.findByRole("heading", { name: "Agent not found" })).toBeVisible();
  expect(screen.getByRole("dialog", { name: "Edit agent" })).toBeVisible();
  expect(screen.queryByLabelText("Instructions")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Back to agents" }));
  await waitFor(() => expect(window.location.pathname).toBe("/library/agents"));
});

const RESEARCH = {
  id: "skill_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f1",
  name: "Customer research",
  description: "Findings",
};
const OLD_NOTES = { id: "skill_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f2", name: "Old notes", archived: true };

// fails if: the editor cannot add a Skill and remove an archived one, the review leaves out the Skills, or the body
// does not carry them (#645)
it("the editor adds a skill and removes an archived one, and the review lists the change", async () => {
  const withOld: AgentResponse = { ...ATLAS, skills: [OLD_NOTES] };
  const { api } = renderEditor(EDIT_PATH, {
    "/api/agents": catalog([withOld]),
    "/api/agents/skills": { status: 200, body: { skills: [RESEARCH] } },
    "/api/collections": { status: 200, body: { collections: [], canCreate: true } },
    "/api/library/data-sources": { status: 200, body: { dataSources: [] } },
    [`/api/agents/${ATLAS.id}/rooms`]: { status: 200, body: { rooms: [], otherRooms: 0 } },
    [`PUT /api/agents/${ATLAS.id}`]: {
      status: 200,
      body: { ...withOld, version: 4, skills: [{ ...RESEARCH, archived: false }] },
    },
  });

  const block = await screen.findByRole("region", { name: "Capabilities and knowledge" });
  expect(await within(block).findByRole("listitem", { name: "Old notes" })).toBeVisible();
  await addCapabilities("Customer research");
  fireEvent.click(within(block).getByRole("button", { name: "Remove Old notes" }));
  fireEvent.click(within(editor()).getByRole("button", { name: "Review changes" }));

  const review = await screen.findByRole("dialog", { name: "Review changes" });
  expect(
    within(within(review).getByRole("list", { name: "What changed" }))
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["SkillsAdded: Customer research · Removed: Old notes"]);
  fireEvent.click(within(review).getByRole("button", { name: "Save" }));

  await waitFor(() => expect(api.bodies).toHaveLength(1));
  expect(api.bodies[0]).toMatchObject({ skillIds: [RESEARCH.id] });
});

// #756 (ADR-0082): the agent's knowledge, picked in Add knowledge.

const collectionOf = (id: string, name: string) => ({
  id: `collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a6${id}`,
  name,
  items: [],
  createdAt: "2026-10-31T09:00:00.000Z",
  canManage: true,
  peopleWithAccess: null,
  roomCount: null,
});
const PLAYBOOK = collectionOf("a1", "Sales playbook");
const NOTION = { id: "datasource_0199e5c2-7f3a-7b4c-8d5e-6f708192a5a1" };
const SOURCED = {
  ...PLAYBOOK,
  items: [{ dataSourceId: NOTION.id, nodeId: "node_1", title: "Pricing", nodeKind: "page" }],
};
const DOCS = collectionOf("a2", "Product docs");
const READS = { status: 200, body: { collections: [PLAYBOOK, DOCS], canCreate: true } };
const KNOWS: AgentResponse = { ...ATLAS, collections: [{ id: PLAYBOOK.id, name: "Sales playbook" }] };

// fails if: the review reads saved knowledge instead of the complete unsaved selection, or names hidden Rooms
it("previews the proposed knowledge before saving and separates current and predicted suspension", async () => {
  const { api } = renderEditor(EDIT_PATH, {
    "/api/agents": catalog([KNOWS]),
    "/api/collections": READS,
    [`POST /api/agents/${ATLAS.id}/knowledge-impact`]: {
      status: 200,
      body: {
        rooms: [
          {
            id: ROOM_A.id,
            name: "Launch plan",
            currentStatus: "active",
            status: "suspended",
            missingAccess: [
              {
                userId: USER.id,
                name: "Ada",
                collections: [{ id: DOCS.id, name: "Product docs" }],
                hiddenCollectionCount: 0,
              },
            ],
          },
        ],
        otherRooms: 2,
      },
    },
  });
  const block = await screen.findByRole("region", { name: "Capabilities and knowledge" });
  await within(block).findByRole("listitem", { name: "Sales playbook" });
  fireEvent.click(within(block).getByRole("button", { name: "Add knowledge" }));
  const picker = await screen.findByRole("dialog", { name: "Add knowledge" });
  fireEvent.click(within(picker).getByRole("button", { name: "Product docs" }));
  fireEvent.click(within(picker).getByRole("button", { name: "Add knowledge" }));
  fireEvent.click(within(block).getByRole("button", { name: "Remove Sales playbook" }));
  fireEvent.click(within(editor()).getByRole("button", { name: "Review changes" }));
  const review = await screen.findByRole("dialog", { name: "Review changes" });
  expect(await within(review).findByText("After saving: Suspended")).toBeVisible();
  expect(within(review).getByText("Current: Active")).toBeVisible();
  expect(within(review).getByText("Launch plan")).toBeVisible();
  expect(within(review).getByText("Ada can't read Product docs.")).toBeVisible();
  expect(within(review).getByText("2 other Rooms you're not in.")).toBeVisible();
  expect(within(review).getByText("3 Rooms include Atlas.")).toBeVisible();
  expect(api.bodies).toEqual([{ collectionIds: [DOCS.id] }]);
  expect(api.requests.filter((request) => request.startsWith("PUT "))).toEqual([]);
  expect(api.requests).not.toContain(`GET /api/agents/${ATLAS.id}/rooms`);
});

// fails if: cancel/reopen reuses a draft's impact, a late response restores names, or a refused preview cannot retry
it("discards an obsolete preview and retries the current empty proposed knowledge without saving", async () => {
  let release!: (reply: { status: number; body: unknown }) => void;
  const waiting = new Promise<{ status: number; body: unknown }>((resolve) => {
    release = resolve;
  });
  const endpoint = `POST /api/agents/${ATLAS.id}/knowledge-impact`;
  const { api } = renderEditor(EDIT_PATH, {
    "/api/agents": catalog([KNOWS]),
    "/api/collections": READS,
    [endpoint]: [
      waiting,
      { status: 404, body: { type: "about:blank", title: "Not found", status: 404, code: "not_found" } },
      {
        status: 200,
        body: {
          rooms: [
            { id: ROOM_A.id, name: "Launch plan", currentStatus: "suspended", status: "active", missingAccess: [] },
          ],
          otherRooms: 1,
        },
      },
    ],
  });
  const block = await screen.findByRole("region", { name: "Capabilities and knowledge" });
  await within(block).findByRole("listitem", { name: "Sales playbook" });
  fireEvent.click(within(block).getByRole("button", { name: "Add knowledge" }));
  const picker = await screen.findByRole("dialog", { name: "Add knowledge" });
  fireEvent.click(within(picker).getByRole("button", { name: "Product docs" }));
  fireEvent.click(within(picker).getByRole("button", { name: "Add knowledge" }));
  fireEvent.click(within(editor()).getByRole("button", { name: "Review changes" }));
  let review = await screen.findByRole("dialog", { name: "Review changes" });
  expect(await within(review).findByText("Reading impact…")).toBeInTheDocument();
  fireEvent.click(within(review).getByRole("button", { name: "Cancel" }));
  fireEvent.click(within(block).getByRole("button", { name: "Remove Product docs" }));
  fireEvent.click(within(block).getByRole("button", { name: "Remove Sales playbook" }));
  fireEvent.click(within(editor()).getByRole("button", { name: "Review changes" }));
  review = await screen.findByRole("dialog", { name: "Review changes" });
  expect(await within(review).findByRole("alert")).toHaveTextContent("Agora received an unexpected response.");
  expect(within(review).queryByRole("list", { name: "Rooms affected by proposed knowledge" })).toBeNull();
  fireEvent.click(within(review).getByRole("button", { name: "Try again" }));
  expect(await within(review).findByText("After saving: Active")).toBeVisible();
  expect(within(review).getByText("Current: Suspended")).toBeVisible();
  expect(within(review).getByText("1 other Room you're not in.")).toBeVisible();
  expect(within(review).getByText("2 Rooms include Atlas.")).toBeVisible();
  await act(async () => {
    release({
      status: 200,
      body: {
        rooms: [{ id: ROOM_A.id, name: "Obsolete Room", currentStatus: "active", status: "active", missingAccess: [] }],
        otherRooms: 0,
      },
    });
    await waiting;
  });
  await waitFor(() => expect(api.signals[api.requests.indexOf(endpoint)]?.aborted).toBe(true));
  expect(within(review).queryByText("Obsolete Room")).toBeNull();
  expect(api.bodies).toEqual([{ collectionIds: [PLAYBOOK.id, DOCS.id] }, { collectionIds: [] }, { collectionIds: [] }]);
  expect(api.requests.filter((request) => request.startsWith("PUT "))).toEqual([]);
});

// fails if: adding and removing Collections does not mark Unsaved changes, the review leaves them out, or the save does
// not send them
it("adding and removing Collections marks unsaved changes, and Review changes saves them", async () => {
  const { api } = renderEditor(EDIT_PATH, {
    "/api/agents": catalog([KNOWS]),
    "/api/collections": READS,
    [`/api/agents/${ATLAS.id}/rooms`]: { status: 200, body: { rooms: [], otherRooms: 0 } },
    [`POST /api/agents/${ATLAS.id}/knowledge-impact`]: { status: 200, body: { rooms: [], otherRooms: 0 } },
    [`PUT /api/agents/${ATLAS.id}`]: {
      status: 200,
      body: { ...KNOWS, version: 4, collections: [{ id: DOCS.id, name: "Product docs" }] },
    },
  });
  const block = await screen.findByRole("region", { name: "Capabilities and knowledge" });
  expect(await within(block).findByRole("listitem", { name: "Sales playbook" })).toBeVisible();
  expect(screen.queryByText("Unsaved changes")).toBeNull();

  fireEvent.click(within(block).getByRole("button", { name: "Add knowledge" }));
  const dialog = await screen.findByRole("dialog", { name: "Add knowledge" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Product docs" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Add knowledge" }));
  fireEvent.click(within(block).getByRole("button", { name: "Remove Sales playbook" }));
  expect(within(editor()).getByText("Unsaved changes")).toBeVisible();
  fireEvent.click(within(editor()).getByRole("button", { name: "Review changes" }));

  const review = await screen.findByRole("dialog", { name: "Review changes" });
  expect(
    within(within(review).getByRole("list", { name: "What changed" }))
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["KnowledgeAdded: Product docs · Removed: Sales playbook"]);
  fireEvent.click(within(review).getByRole("button", { name: "Save" }));

  await waitFor(() => expect(api.bodies).toHaveLength(2));
  expect(api.bodies[0]).toEqual({ collectionIds: [DOCS.id] });
  expect(api.bodies[1]).toEqual({
    name: "Atlas",
    description: "Summarizes the Room",
    instructions: "Be brief.",
    model: "gpt-5",
    collectionIds: [DOCS.id],
  });
});

// fails if: a Collection the agent knows and the list no longer has is named by its id in the review
it("the review names a Collection the list could not give by the agent's name for it", async () => {
  renderEditor(EDIT_PATH, {
    "/api/agents": catalog([KNOWS]),
    "/api/collections": {
      status: 503,
      body: { type: "about:blank", title: "Unavailable", status: 503, code: "unavailable" },
    },
    [`/api/agents/${ATLAS.id}/rooms`]: { status: 200, body: { rooms: [], otherRooms: 0 } },
  });
  const block = await screen.findByRole("region", { name: "Capabilities and knowledge" });
  fireEvent.click(await within(block).findByRole("button", { name: "Remove Sales playbook" }));
  expect(within(block).getByRole("alert")).toHaveTextContent(
    "Couldn't read the Collections you can see. Open the editor again; the agent keeps the ones it has.",
  );
  fireEvent.click(within(editor()).getByRole("button", { name: "Review changes" }));

  const review = await screen.findByRole("dialog", { name: "Review changes" });
  expect(within(review).getByText("Removed: Sales playbook")).toBeVisible();
});

// fails if: someone who does not read every Collection of the agent can save it (ADR-0082)
it("an agent with knowledge the person cannot read cannot be saved", async () => {
  renderEditor(EDIT_PATH, { "/api/agents": catalog([{ ...ATLAS, hiddenCollectionCount: 1 }]) });
  await screen.findByRole("form", { name: "Edit Atlas" });

  type("Instructions", "Answer in one sentence.");

  expect(within(editor()).getByText("Unsaved changes")).toBeVisible();
  expect(within(editor()).getByRole("button", { name: "Review changes" })).toBeDisabled();
  expect(await within(editor()).findByText(/^Needs access you don't have/)).toBeVisible();
});

// fails if: the API's refusal of the Collections does not show in the block, or the contract's limit is not checked
// before saving
it("a refusal of the Collections shows in the block, and more than 20 are refused before saving", async () => {
  const many = Array.from({ length: 21 }, (_, i) =>
    collectionOf(`${String(i).padStart(2, "0")}`, `Collection ${i + 1}`),
  );
  const { api } = renderEditor(EDIT_PATH, {
    "/api/collections": { status: 200, body: { collections: many, canCreate: true } },
  });
  const block = await screen.findByRole("region", { name: "Capabilities and knowledge" });
  fireEvent.click(await within(block).findByRole("button", { name: "Add knowledge" }));
  const dialog = await screen.findByRole("dialog", { name: "Add knowledge" });
  for (const collection of many) fireEvent.click(within(dialog).getByRole("button", { name: collection.name }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Add knowledge" }));
  fireEvent.click(within(editor()).getByRole("button", { name: "Review changes" }));

  expect(await within(block).findByRole("alert")).toHaveTextContent("Choose at most 20 Collections.");
  expect(api.bodies).toEqual([]);
  // Taking one away clears what was said.
  fireEvent.click(within(block).getByRole("button", { name: "Remove Collection 1" }));
  expect(within(block).queryByRole("alert")).toBeNull();
});

// fails if: the API's refusal of a Collection does not go back to the block
it("the API's refusal of a Collection shows in the block", async () => {
  renderEditor(EDIT_PATH, {
    "/api/collections": READS,
    [`/api/agents/${ATLAS.id}/rooms`]: { status: 200, body: { rooms: [], otherRooms: 0 } },
    [`PUT /api/agents/${ATLAS.id}`]: {
      status: 422,
      body: {
        type: "about:blank",
        title: "A Collection is not available",
        status: 422,
        code: "validation_failed",
        detail: "collectionIds: Choose Collections of this workspace that were not removed.",
      },
    },
  });
  const block = await screen.findByRole("region", { name: "Capabilities and knowledge" });
  fireEvent.click(await within(block).findByRole("button", { name: "Add knowledge" }));
  const dialog = await screen.findByRole("dialog", { name: "Add knowledge" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Product docs" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Add knowledge" }));
  fireEvent.click(within(editor()).getByRole("button", { name: "Review changes" }));
  fireEvent.click(
    within(await screen.findByRole("dialog", { name: "Review changes" })).getByRole("button", { name: "Save" }),
  );

  expect(await within(block).findByText("Choose Collections of this workspace that were not removed.")).toBeVisible();
  expect(within(block).getByRole("listitem", { name: "Product docs" })).toBeVisible();
});

// fails if: the data sources, an Owner's to read, are asked for someone else, or not for an Owner
it.each([
  ["owner", true],
  ["member", false],
] as const)("as %s, the editor reads the data sources: %s", async (role, reads) => {
  const { api } = renderEditor("/library/agents/new", {
    "/api/me": { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role } } },
  });
  await screen.findByRole("form", { name: "Create new agent" });
  await waitFor(() => expect(api.requests).toContain("GET /api/collections"));

  expect(api.requests.includes("GET /api/library/data-sources")).toBe(reads);
});

// fails if: a session that ended while the Collections are read leaves the person in the editor
it("a 401 to the Collections signs the person out", async () => {
  renderEditor(EDIT_PATH, {
    // Work reads them for the Library's tree first; the editor's own reading is the one that finds the session ended.
    "/api/collections": [
      { status: 200, body: { collections: [], canCreate: true } },
      { status: 401, body: { type: "about:blank", title: "Sign in to continue", status: 401, code: "unauthorized" } },
    ],
  });

  expect(await screen.findByRole("heading", { name: "Welcome to Agora" })).toBeVisible();
});

// fails if: an Owner is not shown where a Collection's content comes from, or a failed reading of it breaks the editor
it.each([
  [
    "read",
    { status: 200, body: { dataSources: [{ id: NOTION.id, name: "Notion", kind: "notion" }] } },
    /From Notion · 1 page$/,
    "notion",
  ],
  [
    "not read",
    { status: 503, body: { type: "about:blank", title: "Unavailable", status: 503, code: "unavailable" } },
    /^Sales playbook1 page$/,
    "collection",
  ],
] as const)(
  "with the data sources %s, an Owner's Add knowledge shows each Collection's origin",
  async (_, sources, text, mark) => {
    renderEditor(EDIT_PATH, {
      "/api/collections": { status: 200, body: { collections: [SOURCED], canCreate: true } },
      "/api/library/data-sources": sources,
    });
    const block = await screen.findByRole("region", { name: "Capabilities and knowledge" });
    fireEvent.click(await within(block).findByRole("button", { name: "Add knowledge" }));
    const playbook = within(await screen.findByRole("dialog", { name: "Add knowledge" })).getByRole("button", {
      name: "Sales playbook",
    });

    await waitFor(() => expect(playbook).toHaveTextContent(text));
    expect(playbook.querySelector("[data-provider]")?.getAttribute("data-provider")).toBe(mark);
  },
);

// fails if: opening with Metis puts the agent's identity after the long instructions and capability sections
it("a new agent shows its name and description before behavior while Metis keeps the focus", async () => {
  renderEditor("/library/agents/new");
  await screen.findByRole("form", { name: "Create new agent" });
  expect(field("Name").compareDocumentPosition(field("Instructions")) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(4);
  expect(field("Description").compareDocumentPosition(field("Instructions")) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
    4,
  );
  expect(screen.getByRole("textbox", { name: "Message" })).toHaveFocus();
});

// fails if: the creation review drops chosen resources, merges their names, or leaves an empty description ambiguous
it("the creation review names every selected resource and explicitly describes an empty description", async () => {
  const support = { ...LINEAR, id: "tool_0199e5c2-7f3a-7b4c-8d5e-6f708192a8c2", name: "Support desk" };
  const notes = { ...RESEARCH, id: OLD_NOTES.id, name: "Meeting notes" };
  const { api } = renderEditor("/library/agents/new/scratch", {
    "/api/agents/tools": { status: 200, body: { tools: [LINEAR, support] } },
    "/api/agents/skills": { status: 200, body: { skills: [RESEARCH, notes] } },
    "/api/collections": READS,
  });
  await screen.findByRole("form", { name: "Create new agent" });
  type("Name", "Atlas");
  type("Instructions", "Cite sources.");
  type("Description", "   ");
  await within(field("Model")).findByRole("option", { name: "GPT-5" });
  fireEvent.change(field("Model"), { target: { value: "gpt-5" } });
  await addCapabilities("Linear", "Support desk", "Customer research", "Meeting notes");
  fireEvent.click(within(editor()).getByRole("button", { name: "Add knowledge" }));
  const knowledge = await screen.findByRole("dialog", { name: "Add knowledge" });
  fireEvent.click(within(knowledge).getByRole("button", { name: "Sales playbook" }));
  fireEvent.click(within(knowledge).getByRole("button", { name: "Product docs" }));
  fireEvent.click(within(knowledge).getByRole("button", { name: "Add knowledge" }));
  fireEvent.click(within(editor()).getByRole("button", { name: "Review configuration" }));
  const review = await screen.findByRole("dialog", { name: "Review agent" });
  expect(
    within(review)
      .getAllByRole("definition")
      .map((value) => value.textContent),
  ).toEqual([
    "Atlas",
    "None",
    "Cite sources.",
    "GPT-5",
    "Low",
    "Linear, Support desk",
    "Customer research, Meeting notes",
    "Sales playbook, Product docs",
  ]);
  expect(api.bodies).toEqual([]);
});

// fails if: validation leaves focus at the footer instead of showing the first invalid field
it.each([
  { name: "Name", value: "" },
  { name: "Description", value: "x".repeat(161) },
  { name: "Instructions", value: "" },
  { name: "Model", value: "" },
])("validation focuses and scrolls to the invalid $name field", async ({ name, value }) => {
  const { api } = renderEditor("/library/agents/new");
  await screen.findByRole("form", { name: "Create new agent" });
  type("Name", "Atlas");
  type("Instructions", "Be brief.");
  await within(field("Model")).findByRole("option", { name: "GPT-5" });
  fireEvent.change(field("Model"), { target: { value: "gpt-5" } });
  type(name, value);
  const invalid = field(name);
  const scroll = vi.spyOn(invalid, "scrollIntoView");
  const review = within(editor()).getByRole("button", { name: "Review configuration" });
  review.focus();
  fireEvent.click(review);
  await waitFor(() => expect(invalid).toHaveFocus());
  expect(invalid).toHaveAttribute("aria-invalid", "true");
  expect(scroll).toHaveBeenCalledWith({ block: "center" });
  expect(api.bodies).toEqual([]);
});

// fails if: a model removed while the review is open sends focus to Name instead of back to the Model choice
it("a model refused after confirmation returns to the Model field after the review closes", async () => {
  renderEditor("/library/agents/new", {
    "POST /api/agents": {
      status: 400,
      body: {
        type: "about:blank",
        title: "The model is not available",
        status: 400,
        code: "model_not_supported",
        detail: "model: Choose one of the models offered.",
      },
    },
  });
  await screen.findByRole("form", { name: "Create new agent" });
  type("Name", "Atlas");
  type("Instructions", "Be brief.");
  await within(field("Model")).findByRole("option", { name: "GPT-5" });
  fireEvent.change(field("Model"), { target: { value: "gpt-5" } });
  fireEvent.click(within(editor()).getByRole("button", { name: "Review configuration" }));
  fireEvent.click(
    within(await screen.findByRole("dialog", { name: "Review agent" })).getByRole("button", { name: "Create agent" }),
  );
  await waitFor(() => expect(field("Model")).toHaveFocus());
  expect(field("Model")).toHaveAccessibleDescription("Choose one of the models offered.");
});

// fails if: the model picker mixes providers in one list, or its search does not narrow the models (#1225)
it("the model picker groups the models by provider, and its search narrows them", async () => {
  renderEditor("/library/agents/new/scratch", {
    "/api/agents/models": {
      status: 200,
      body: {
        models: [
          { id: "gpt-6-luna", name: "GPT-6 Luna", provider: "openai" },
          { id: "gpt-6-sol", name: "GPT-6 Sol", provider: "openai" },
          { id: "claude-opus-5-5", name: "Claude Opus 5.5", provider: "anthropic" },
          { id: "deepseek-flash", name: "DeepSeek V4.1 Flash", provider: "deepseek" },
        ],
        defaultModelId: "gpt-6-luna",
      },
    },
  });
  await screen.findByRole("form", { name: "Create new agent" });
  await waitFor(() => expect(field("Model")).toHaveValue("gpt-6-luna"));
  const groups = () =>
    within(field("Model"))
      .getAllByRole("group")
      .map((group) => [
        group.getAttribute("label"),
        within(group)
          .getAllByRole("option")
          .map((option) => option.textContent),
      ]);

  expect(groups()).toEqual([
    ["OpenAI", ["GPT-6 Luna", "GPT-6 Sol"]],
    ["Anthropic", ["Claude Opus 5.5"]],
    ["DeepSeek", ["DeepSeek V4.1 Flash"]],
  ]);

  fireEvent.change(screen.getByRole("searchbox", { name: "Search models" }), { target: { value: "opus" } });

  // The chosen model stays choosable while the search hides the rest of its group.
  expect(groups()).toEqual([
    ["OpenAI", ["GPT-6 Luna"]],
    ["Anthropic", ["Claude Opus 5.5"]],
  ]);
});

// #1292: fails if: a model the subscription covers is offered only one way, or choosing the subscription's saves the
// API key's
it("the model picker offers a model both by API key and by the subscription, and saves the one chosen", async () => {
  const created: AgentResponse = {
    ...ATLAS,
    model: { id: "subscription:gpt-6-luna", name: "GPT-6 Luna (subscription)" },
    reasoningLevel: "low",
  };
  const { api } = renderEditor("/library/agents/new/scratch", {
    "/api/agents/models": {
      status: 200,
      body: {
        models: [
          { id: "gpt-6-luna", name: "GPT-6 Luna", provider: "openai" },
          { id: "subscription:gpt-6-luna", name: "GPT-6 Luna (subscription)", provider: "openai-codex" },
        ],
        defaultModelId: "gpt-6-luna",
      },
    },
    "POST /api/agents": { status: 201, body: created },
  });
  await screen.findByRole("form", { name: "Create new agent" });
  await waitFor(() => expect(field("Model")).toHaveValue("gpt-6-luna"));
  expect(
    within(field("Model"))
      .getAllByRole("group")
      .map((group) => group.getAttribute("label")),
  ).toEqual(["OpenAI", "OpenAI (subscription)"]);

  fireEvent.change(field("Model"), { target: { value: "subscription:gpt-6-luna" } });
  type("Name", "Atlas");
  type("Instructions", "Be brief.");
  fireEvent.click(within(editor()).getByRole("button", { name: "Review configuration" }));
  fireEvent.click(
    within(await screen.findByRole("dialog", { name: "Review agent" })).getByRole("button", { name: "Create agent" }),
  );

  await waitFor(() => expect(api.bodies).toHaveLength(1));
  expect(api.bodies[0]).toMatchObject({ model: "subscription:gpt-6-luna" });
});

// #1302: fails if: the agent's reasoning level is not shown, changing it alone is not a change to review, or the save
// does not send the level chosen
it("the editor shows the agent's reasoning level, and changing it alone is reviewed and saved", async () => {
  const { api } = renderEditor(EDIT_PATH, {
    [`/api/agents/${ATLAS.id}/rooms`]: { status: 200, body: { rooms: [], otherRooms: 0 } },
    [`PUT /api/agents/${ATLAS.id}`]: { status: 200, body: { ...ATLAS, reasoningLevel: "high", version: 4 } },
  });

  expect(await screen.findByRole("heading", { level: 1, name: "Edit Atlas" })).toBeVisible();
  expect(field("Reasoning")).toHaveValue("low");
  expect(within(editor()).getByRole("button", { name: "Review changes" })).toBeDisabled();

  type("Reasoning", "high");
  fireEvent.click(within(editor()).getByRole("button", { name: "Review changes" }));

  const review = await screen.findByRole("dialog", { name: "Review changes" });
  const changed = within(review).getByRole("list", { name: "What changed" });
  expect(
    within(changed)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["ReasoningLow → High"]);
  fireEvent.click(within(review).getByRole("button", { name: "Save" }));

  await waitFor(() => expect(window.location.pathname).toBe("/library/agents"));
  expect(api.bodies).toEqual([
    {
      name: "Atlas",
      description: "Summarizes the Room",
      instructions: "Be brief.",
      model: "gpt-5",
      reasoningLevel: "high",
    },
  ]);
});

// fails if: Edit does not offer who can talk to the agent, or saving it submits the agent's form or a new version
// (ADR-0169: the audience is saved on its own)
it("Edit sets who can talk to the agent on its own, without saving a version", async () => {
  const chosen = { kind: "chosen", people: [], groups: [], canChange: true, choices: { people: [], groups: [] } };
  const { api } = renderEditor(EDIT_PATH, {
    [`PUT /api/agents/${ATLAS.id}/talk-audience`]: { status: 200, body: chosen },
  });
  const section = await screen.findByRole("heading", { level: 2, name: "Who can talk to this agent" });
  expect(section).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: "Change" }));
  fireEvent.click(screen.getByRole("radio", { name: "Chosen people and groups" }));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));

  expect(await screen.findByText("Only who manages Atlas.")).toBeTruthy();
  expect(api.requests.filter((call) => call.startsWith("PUT "))).toEqual([`PUT /api/agents/${ATLAS.id}/talk-audience`]);
});

// #1409 (ADR-0170): a new agent starts with the Company; the API gives it when nothing is sent.
const COMPANY = { ...collectionOf("c1", "Company"), audience: "open" as const, isCompany: true };

async function createNew(routes: Parameters<typeof renderApp>[0], change?: () => Promise<void>) {
  const { api } = renderEditor("/library/agents/new/scratch", {
    "/api/collections": { status: 200, body: { collections: [COMPANY, DOCS], canCreate: true } },
    "POST /api/agents": { status: 201, body: ATLAS },
    "/api/agents/models": { status: 200, body: { ...MODELS.body, defaultModelId: "gpt-5" } },
    ...routes,
  });
  await screen.findByRole("form", { name: "Create new agent" });
  await waitFor(() => expect(field("Model")).toHaveValue("gpt-5"));
  const block = await screen.findByRole("region", { name: "Capabilities and knowledge" });
  expect(await within(block).findByRole("listitem", { name: "Company" })).toBeVisible();
  await change?.();
  type("Name", "Atlas");
  type("Description", "Summarizes the Room");
  type("Instructions", "Be brief.");
  fireEvent.click(within(editor()).getByRole("button", { name: "Review configuration" }));
  fireEvent.click(
    within(await screen.findByRole("dialog", { name: "Review agent" })).getByRole("button", { name: "Create agent" }),
  );
  await waitFor(() => expect(api.bodies).toHaveLength(1));
  return api.bodies[0];
}

// fails if: a new agent does not show the Company, sends it when untouched, or gets it back after it was removed
it("a new agent starts with the Company, which goes with it untouched and stays out once removed", async () => {
  expect(await createNew({})).toEqual({
    name: "Atlas",
    description: "Summarizes the Room",
    instructions: "Be brief.",
    model: "gpt-5",
  });
});

it("a new agent whose Company was removed is created without Collections", async () => {
  const body = await createNew({}, async () => {
    const block = screen.getByRole("region", { name: "Capabilities and knowledge" });
    fireEvent.click(within(block).getByRole("button", { name: "Remove Company" }));
  });
  expect(body).toMatchObject({ collectionIds: [] });
});
