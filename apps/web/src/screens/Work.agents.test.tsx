import type { AgentResponse } from "@agora/contracts";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { NO_ROOMS, renderApp, SIGNED_IN, sidebar, USER, WORKSPACE } from "../testing/render-app.tsx";

afterEach(() => {
  vi.restoreAllMocks();
});

const ADA = { id: USER.id, name: USER.name };
const ATLAS: AgentResponse = {
  id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1",
  name: "Atlas",
  description: "Summarizes the Room",
  instructions: "Be brief.",
  model: { id: "gpt-5", name: "GPT-5" },
  version: 3,
  archived: false,
  createdBy: ADA,
  editedBy: { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b9", name: "Grace Hopper" },
  canManage: true,
  tools: [],
};
const SCOUT: AgentResponse = {
  ...ATLAS,
  id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2",
  name: "Scout",
  description: "Finds sources",
  version: 1,
  editedBy: ADA,
};
const ARCHIVED: AgentResponse = {
  ...ATLAS,
  id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d3",
  name: "Old Atlas",
  description: "Retired",
  archived: true,
};
const MODELS = { status: 200, body: { models: [{ id: "gpt-5", name: "GPT-5", provider: "openai" }] } };
const AS_MEMBER = { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role: "member" } } };
const catalog = (agents: AgentResponse[], canCreate = true) => ({ status: 200, body: { agents, canCreate } });
const problem = (status: number, code: string, detail: string) => ({
  status,
  body: { type: "about:blank", title: "Refused", status, code, detail },
});

// fails if: Library does not lead to Agents, or the catalog has tabs other than Workspace and Archived
it("Library opens Agents with only the Workspace and Archived tabs, each agent with its description", async () => {
  renderApp({
    "/api/me": SIGNED_IN,
    "/api/rooms": NO_ROOMS,
    "/api/agents": catalog([ATLAS, SCOUT, ARCHIVED]),
    "/api/agents/models": MODELS,
  });

  await screen.findByRole("navigation", { name: "Sidebar" });
  fireEvent.click(within(sidebar()).getByRole("button", { name: "Library" }));

  expect(await screen.findByRole("heading", { level: 1, name: "Agents" })).toBeVisible();
  expect(window.location.pathname).toBe("/library/agents");
  // The heading shows at once and the tabs only with the catalog: waiting for the heading alone failed under load (#187).
  expect((await screen.findAllByRole("tab")).map((tab) => tab.textContent)).toEqual(["Workspace", "Archived"]);
  const atlas = await screen.findByRole("listitem", { name: "Atlas" });
  expect(within(atlas).getByText("Summarizes the Room")).toBeVisible();
  expect(screen.queryByRole("listitem", { name: "Old Atlas" })).toBeNull();
  expect(screen.getByRole("button", { name: "New agent" })).toBeVisible();
});

// fails if: a person who may not create or change agents sees the buttons for it
it("a person not allowed sees the catalog without New agent, Edit or Archive", async () => {
  renderApp(
    {
      "/api/me": AS_MEMBER,
      "/api/rooms": NO_ROOMS,
      "/api/agents": catalog([{ ...ATLAS, canManage: false }], false),
      "/api/agents/models": MODELS,
    },
    "/library/agents",
  );

  const atlas = await screen.findByRole("listitem", { name: "Atlas" });
  expect(screen.queryByRole("button", { name: "New agent" })).toBeNull();
  // #178: Edit and Archive live in the row menu, so the menu itself is what must not show.
  expect(within(atlas).queryByRole("button", { name: "Actions for Atlas" })).toBeNull();
});

// fails if: search ignores the description, or keeps agents that do not match
it("search filters by name and description", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/agents": catalog([ATLAS, SCOUT]),
      "/api/agents/models": MODELS,
    },
    "/library/agents",
  );
  await screen.findByRole("listitem", { name: "Atlas" });

  fireEvent.change(screen.getByRole("searchbox", { name: "Search agents" }), { target: { value: "sources" } });

  expect(screen.queryByRole("listitem", { name: "Atlas" })).toBeNull();
  expect(screen.getByRole("listitem", { name: "Scout" })).toBeVisible();
});

// fails if: a created agent does not show in the Workspace tab
it("New agent creates an agent and lists it in the Workspace tab", async () => {
  const created: AgentResponse = { ...SCOUT, name: "Análise de Mercado", description: "" };
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/agents": catalog([ATLAS]),
      "/api/agents/models": MODELS,
      "POST /api/agents": { status: 201, body: created },
    },
    "/library/agents",
  );
  await screen.findByRole("listitem", { name: "Atlas" });

  fireEvent.click(screen.getByRole("button", { name: "New agent" }));
  const form = await screen.findByRole("dialog", { name: "New agent" });
  fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "Análise de Mercado" } });
  fireEvent.change(within(form).getByLabelText("Instructions"), { target: { value: "Be brief." } });
  fireEvent.change(within(form).getByLabelText("Model"), { target: { value: "gpt-5" } });
  fireEvent.click(within(form).getByRole("button", { name: "Create agent" }));

  expect(await screen.findByRole("listitem", { name: "Análise de Mercado" })).toBeVisible();
  expect(api.bodies).toEqual([
    { name: "Análise de Mercado", description: "", instructions: "Be brief.", model: "gpt-5" },
  ]);
});

// fails if: the card leaves out the model, the version or who created and last edited the agent
it("opening an agent shows its card: badge, description, model, version, creator and last editor", async () => {
  renderApp(
    { "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS, "/api/agents": catalog([ATLAS]), "/api/agents/models": MODELS },
    "/library/agents",
  );

  fireEvent.click(await screen.findByRole("button", { name: "Atlas" }));

  const card = await screen.findByRole("dialog", { name: "Atlas" });
  expect(within(card).getByText("Agent")).toBeVisible();
  expect(within(card).getByText("Summarizes the Room")).toBeVisible();
  expect(within(card).getByText("GPT-5")).toBeVisible();
  expect(within(card).getByText("Version 3")).toBeVisible();
  expect(within(card).getByText("Ada Lovelace")).toBeVisible();
  expect(within(card).getByText("Grace Hopper")).toBeVisible();
});

// fails if: archiving does not ask first, or the agent stays in the Workspace tab
it("Archive asks first, then moves the agent to the Archived tab", async () => {
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/agents": catalog([ATLAS]),
      "/api/agents/models": MODELS,
      [`POST /api/agents/${ATLAS.id}/archive`]: { status: 200, body: { ...ATLAS, archived: true } },
    },
    "/library/agents",
  );

  fireEvent.pointerDown(
    within(await screen.findByRole("listitem", { name: "Atlas" })).getByRole("button", { name: "Actions for Atlas" }),
    { button: 0, ctrlKey: false },
  );
  fireEvent.click(await screen.findByRole("menuitem", { name: "Archive" }));
  const confirm = await screen.findByRole("alertdialog", { name: "Archive Atlas?" });
  expect(within(confirm).getByText(/stops answering mentions/)).toBeVisible();
  fireEvent.click(within(confirm).getByRole("button", { name: "Archive" }));

  // While the confirmation is open the list is hidden from the queries, so Atlas looks gone before the API answers;
  // the confirmation closing is the answer arriving (#187).
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(screen.queryByRole("listitem", { name: "Atlas" })).toBeNull();
  expect(api.requests).toContain(`POST /api/agents/${ATLAS.id}/archive`);
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Archived" }));
  const archived = await screen.findByRole("listitem", { name: "Atlas" });
  fireEvent.pointerDown(within(archived).getByRole("button", { name: "Actions for Atlas" }), {
    button: 0,
    ctrlKey: false,
  });
  expect(await screen.findByRole("menuitem", { name: "Restore" })).toBeVisible();
});

// fails if: a restore refused for a taken name does not ask for a new one, or does not send it
it("restoring an agent whose name was taken asks for a new name", async () => {
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/agents": catalog([ARCHIVED]),
      "/api/agents/models": MODELS,
      [`POST /api/agents/${ARCHIVED.id}/restore`]: [
        problem(409, "agent_name_taken", "name: Another agent in this workspace has this name."),
        { status: 200, body: { ...ARCHIVED, name: "Atlas Classic", archived: false } },
      ],
    },
    "/library/agents",
  );
  fireEvent.mouseDown(await screen.findByRole("tab", { name: "Archived" }));

  fireEvent.pointerDown(
    within(await screen.findByRole("listitem", { name: "Old Atlas" })).getByRole("button", {
      name: "Actions for Old Atlas",
    }),
    { button: 0, ctrlKey: false },
  );
  fireEvent.click(await screen.findByRole("menuitem", { name: "Restore" }));
  const form = await screen.findByRole("dialog", { name: "Choose a new name" });
  fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "Atlas Classic" } });
  fireEvent.click(within(form).getByRole("button", { name: "Restore" }));

  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Choose a new name" })).toBeNull());
  expect(api.bodies).toEqual([{}, { name: "Atlas Classic" }]);
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Workspace" }));
  expect(await screen.findByRole("listitem", { name: "Atlas Classic" })).toBeVisible();
});

// fails if: Library → Agents leaves out the connection band that #121 puts under the header of every area
it("offline, Agents shows the connection band under its header", async () => {
  renderApp({
    "/api/me": SIGNED_IN,
    "/api/rooms": NO_ROOMS,
    "/api/agents": catalog([ATLAS]),
    "/api/agents/models": MODELS,
  });
  await screen.findByRole("navigation", { name: "Sidebar" });
  fireEvent.click(within(sidebar()).getByRole("button", { name: "Library" }));
  expect(await screen.findByRole("heading", { level: 1, name: "Agents" })).toBeVisible();

  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  act(() => {
    window.dispatchEvent(new Event("offline"));
  });

  expect(screen.getByRole("status", { name: "Connection" })).toHaveTextContent("You're offline.");
});

// fails if: closing the archive confirmation leaves its Room-impact reading alive
it("closing the archive confirmation cancels its Room-impact reading", async () => {
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/agents": catalog([ATLAS]),
      [`/api/agents/${ATLAS.id}/rooms`]: Promise.withResolvers<never>().promise,
    },
    "/library/agents",
  );
  fireEvent.keyDown(
    within(await screen.findByRole("listitem", { name: "Atlas" })).getByRole("button", { name: "Actions for Atlas" }),
    { key: "Enter" },
  );
  fireEvent.click(await screen.findByRole("menuitem", { name: "Archive" }));
  const dialog = await screen.findByRole("alertdialog", { name: "Archive Atlas?" });
  await waitFor(() => expect(api.requests).toContain(`GET /api/agents/${ATLAS.id}/rooms`));
  const signal = api.signals[api.requests.indexOf(`GET /api/agents/${ATLAS.id}/rooms`)];
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(signal?.aborted).toBe(true);
});

// fails if: the address of an agent's editor, where the line of a failure in a Room leads who manages the agent
// (#648), does not open that agent's editor, opens it for who may not edit it, or closing it keeps the address
it("the address of an agent's editor opens it for who may edit the agent, and closing it goes back to Agents", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/agents": catalog([ATLAS, SCOUT]),
      "/api/agents/models": MODELS,
      "/api/agents/tools": { status: 200, body: { tools: [] } },
    },
    `/library/agents/${SCOUT.id}/edit`,
  );

  const form = await screen.findByRole("dialog", { name: "Edit agent" });
  expect(within(form).getByLabelText("Name")).toHaveValue("Scout");
  fireEvent.click(within(form).getByRole("button", { name: "Cancel" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(window.location.pathname).toBe("/library/agents");
});

// fails if: the address of the editor opens it for an agent the person may not manage
it("the address of an agent's editor leaves who may not edit the agent on Agents, without the editor", async () => {
  renderApp(
    {
      "/api/me": AS_MEMBER,
      "/api/rooms": NO_ROOMS,
      "/api/agents": catalog([{ ...ATLAS, canManage: false }], false),
      "/api/agents/models": MODELS,
    },
    `/library/agents/${ATLAS.id}/edit`,
  );

  await waitFor(() => expect(window.location.pathname).toBe("/library/agents"));
  expect(await screen.findByRole("heading", { level: 1, name: "Agents" })).toBeVisible();
  expect(screen.queryByRole("dialog")).toBeNull();
});
