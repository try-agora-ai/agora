import type { AgentResponse } from "@agora/contracts";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  NO_EVENTS,
  NO_ROOMS,
  ROOM_A,
  ROOMS,
  renderApp,
  roomDetail,
  SIGNED_IN,
  sidebar,
  USER,
  WORKSPACE,
} from "../testing/render-app.tsx";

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
  skills: [],
  collections: [],
  hiddenCollectionCount: 0,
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
  expect(
    within(await screen.findByRole("group", { name: "Agent catalogs" }))
      .getAllByRole("button")
      .map((filter) => filter.textContent),
  ).toEqual(["Workspace", "Archived"]);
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
      // #431, #649: the catalog, New agent, the editor of the agent created, then the catalog again.
      "/api/agents": [catalog([ATLAS]), catalog([ATLAS]), catalog([ATLAS, created]), catalog([ATLAS, created])],
      "/api/agents/models": MODELS,
      "/api/agents/tools": { status: 200, body: { tools: [] } },
      "/api/agents/skills": { status: 200, body: { skills: [] } },
      "POST /api/agents": { status: 201, body: created },
    },
    "/library/agents",
  );
  await screen.findByRole("listitem", { name: "Atlas" });

  fireEvent.pointerDown(screen.getByRole("button", { name: "New agent" }), { button: 0, ctrlKey: false });
  fireEvent.click(await screen.findByRole("menuitem", { name: "From scratch" }));
  const form = await screen.findByRole("form", { name: "Create new agent" });
  fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "Análise de Mercado" } });
  fireEvent.change(within(form).getByLabelText("Instructions"), { target: { value: "Be brief." } });
  await within(form).findByRole("option", { name: "GPT-5" });
  fireEvent.change(within(form).getByLabelText("Model"), { target: { value: "gpt-5" } });
  fireEvent.click(within(form).getByRole("button", { name: "Review configuration" }));
  fireEvent.click(
    within(await screen.findByRole("dialog", { name: "Review agent" })).getByRole("button", { name: "Create agent" }),
  );
  // #649: saving opens the editor of the agent created; back from it, the list has the agent.
  expect(await screen.findByRole("heading", { level: 1, name: "Edit Análise de Mercado" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));

  expect(await screen.findByRole("listitem", { name: "Análise de Mercado" })).toBeVisible();
  expect(api.bodies).toEqual([
    { name: "Análise de Mercado", description: "", instructions: "Be brief.", model: "gpt-5" },
  ]);
});

// fails if: an agent of the catalog opens anywhere but its own address, or its page is not the agent's (#429)
it("opening an agent goes to its page, at its own address, with Info and Used by", async () => {
  window.history.replaceState(null, "", "/library/agents");
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/agents": catalog([ATLAS]),
      "/api/agents/models": MODELS,
      [`/api/agents/${ATLAS.id}`]: { status: 200, body: ATLAS },
      [`/api/agents/${ATLAS.id}/rooms`]: { status: 200, body: { rooms: [], otherRooms: 0 } },
    },
    "/library/agents",
  );

  fireEvent.click(await screen.findByRole("button", { name: "Atlas" }));

  expect(await screen.findByRole("heading", { level: 1, name: "Atlas" })).toBeVisible();
  expect(window.location.pathname).toBe(`/library/agents/${ATLAS.id}`);
  expect(screen.getByRole("tab", { name: "Info" })).toHaveAttribute("aria-selected", "true");
  expect(await screen.findByRole("tab", { name: "Used by · 0" })).toBeVisible();
  expect(screen.queryByRole("dialog")).toBeNull();
});

// fails if: the agent's page does not lead back to Agents, to its editor or to a Room of Used by
it("the agent's page leads back to Agents, to its editor, and to a Room it is in; the catalog's Edit to the editor", async () => {
  const used = { rooms: [{ id: ROOM_A.id, name: ROOM_A.name }], otherRooms: 0 };
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": ROOMS,
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [`/api/rooms/${ROOM_A.id}/events`]: NO_EVENTS,
      "/api/agents": catalog([ATLAS]),
      "/api/agents/models": MODELS,
      "/api/agents/tools": { status: 200, body: { tools: [] } },
      "/api/agents/skills": { status: 200, body: { skills: [] } },
      [`/api/agents/${ATLAS.id}`]: { status: 200, body: ATLAS },
      [`/api/agents/${ATLAS.id}/rooms`]: { status: 200, body: used },
    },
    `/library/agents/${ATLAS.id}`,
  );
  const page = async () => {
    window.history.replaceState(null, "", `/library/agents/${ATLAS.id}`);
    fireEvent.popState(window);
    return screen.findByRole("heading", { level: 1, name: "Atlas" });
  };

  await page();
  fireEvent.click(screen.getByRole("button", { name: "All agents" }));
  await waitFor(() => expect(window.location.pathname).toBe("/library/agents"));
  await screen.findByRole("list", { name: "Workspace agents" });
  // The catalog's own Edit, in the row's menu, leads to the same editor.
  fireEvent.pointerDown(await screen.findByRole("button", { name: "Actions for Atlas" }), {
    button: 0,
    ctrlKey: false,
  });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Edit" }));
  await waitFor(() => expect(window.location.pathname).toBe(`/library/agents/${ATLAS.id}/edit`));

  await page();
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  await waitFor(() => expect(window.location.pathname).toBe(`/library/agents/${ATLAS.id}/edit`));

  await page();
  fireEvent.mouseDown(await screen.findByRole("tab", { name: "Used by · 1" }));
  fireEvent.click(screen.getByRole("link", { name: ROOM_A.name }));
  await waitFor(() => expect(window.location.pathname).toBe(`/rooms/${ROOM_A.id}`));
});

// fails if: the address of an agent the API does not find, as one of another workspace, shows anything but Page not
// found
it("the address of an agent of another workspace reads Page not found", async () => {
  const notFound = { status: 404, body: { type: "about:blank", title: "Not found", status: 404, code: "not_found" } };
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [`/api/agents/${ATLAS.id}`]: notFound,
      [`/api/agents/${ATLAS.id}/rooms`]: notFound,
    },
    `/library/agents/${ATLAS.id}`,
  );

  expect(await screen.findByText("Page not found")).toBeVisible();
  expect(screen.getByRole("button", { name: "Go to Agents" })).toBeVisible();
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
  fireEvent.click(screen.getByRole("button", { name: "Archived" }));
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
  fireEvent.click(await screen.findByRole("button", { name: "Archived" }));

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
  fireEvent.click(screen.getByRole("button", { name: "Workspace" }));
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

const EDITOR_ROUTES = {
  "/api/me": SIGNED_IN,
  "/api/rooms": NO_ROOMS,
  "/api/agents": catalog([ATLAS]),
  "/api/agents/models": MODELS,
  "/api/agents/tools": { status: 200, body: { tools: [] } },
  "/api/agents/skills": { status: 200, body: { skills: [] } },
};

/** From the home of Work to Library → Agents, a move to another page, which takes the focus to its title (#475). */
async function openAgents() {
  await screen.findByRole("navigation", { name: "Sidebar" });
  fireEvent.click(within(sidebar()).getByRole("button", { name: "Library" }));
  await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Agents" })).toHaveFocus());
}

// fails if: New agent opens anywhere but over the catalog at its own address, closing it leaves the focus off the
// button that opened it, or reloading does not reopen it (#741)
it("New agent opens over the catalog at its own address, gives the focus back, and reopens on reload", async () => {
  window.history.replaceState(null, "", "/");
  renderApp(EDITOR_ROUTES);
  await openAgents();
  const opener = await screen.findByRole("button", { name: "New agent" });
  opener.focus();
  fireEvent.pointerDown(opener, { button: 0, ctrlKey: false });
  fireEvent.click(await screen.findByRole("menuitem", { name: "With Metis" }));

  const form = await screen.findByRole("form", { name: "Create new agent" });
  expect(window.location.pathname).toBe("/library/agents/new");
  // #762, #763: With Metis opens on Metis.
  expect(screen.getByRole("tab", { name: "Metis" })).toHaveAttribute("aria-selected", "true");
  // The catalog stays under it, out of reach.
  expect(opener.closest('[aria-hidden="true"]')).not.toBeNull();
  fireEvent.click(within(form).getByRole("button", { name: "Cancel" }));

  await waitFor(() => expect(window.location.pathname).toBe("/library/agents"));
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(opener).toHaveFocus());

  cleanup();
  renderApp(EDITOR_ROUTES, "/library/agents/new");
  expect(await screen.findByRole("dialog", { name: "Create new agent" })).toBeVisible();
  expect(await screen.findByRole("form", { name: "Create new agent" })).toBeVisible();
});

// fails if: From scratch opens anywhere but at its own address, on Metis, or off the form (#763)
it("New agent ▾ From scratch opens the form at its own address, with the focus on the name", async () => {
  window.history.replaceState(null, "", "/");
  renderApp(EDITOR_ROUTES);
  await openAgents();
  fireEvent.pointerDown(await screen.findByRole("button", { name: "New agent" }), { button: 0, ctrlKey: false });
  fireEvent.click(await screen.findByRole("menuitem", { name: "From scratch" }));

  const form = await screen.findByRole("form", { name: "Create new agent" });
  expect(window.location.pathname).toBe("/library/agents/new/scratch");
  expect(screen.getByRole("tab", { name: "Summary" })).toHaveAttribute("aria-selected", "true");
  await waitFor(() => expect(within(form).getByLabelText("Name")).toHaveFocus());
});

// fails if: Edit opens anywhere but over the catalog at the agent's address, or closing it leaves the focus off the
// button of the row whose menu opened it (#741)
it("Edit opens over the catalog at the agent's address, and closing gives the focus back to its row", async () => {
  window.history.replaceState(null, "", "/");
  renderApp(EDITOR_ROUTES);
  await openAgents();
  const actions = within(await screen.findByRole("listitem", { name: "Atlas" })).getByRole("button", {
    name: "Actions for Atlas",
  });
  actions.focus();
  fireEvent.pointerDown(actions, { button: 0, ctrlKey: false });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Edit" }));

  expect(await screen.findByRole("form", { name: "Edit Atlas" })).toBeVisible();
  expect(window.location.pathname).toBe(`/library/agents/${ATLAS.id}/edit`);
  fireEvent.click(screen.getByRole("button", { name: "Close" }));

  await waitFor(() => expect(window.location.pathname).toBe("/library/agents"));
  await waitFor(() => expect(actions).toHaveFocus());
});

/** Opens the editor of an agent of the catalog from its row's menu. */
async function editFromRow(name: string) {
  fireEvent.pointerDown(
    within(await screen.findByRole("listitem", { name })).getByRole("button", { name: `Actions for ${name}` }),
    { button: 0, ctrlKey: false },
  );
  fireEvent.click(await screen.findByRole("menuitem", { name: "Edit" }));
  return screen.findByRole("form", { name: `Edit ${name}` });
}

// fails if: the catalog under the editor keeps showing what it read before a save, the first time or the next (#741)
it("each save reads the catalog under the editor again", async () => {
  const prime: AgentResponse = { ...ATLAS, name: "Atlas Prime", version: 4 };
  const max: AgentResponse = { ...ATLAS, name: "Atlas Max", version: 5 };
  window.history.replaceState(null, "", "/library/agents");
  renderApp(
    {
      ...EDITOR_ROUTES,
      // The catalog, then for each save: the editor, the catalog read again.
      "/api/agents": [catalog([ATLAS]), catalog([ATLAS]), catalog([prime]), catalog([prime]), catalog([max])],
      [`/api/agents/${ATLAS.id}/rooms`]: { status: 200, body: { rooms: [], otherRooms: 0 } },
      [`PUT /api/agents/${ATLAS.id}`]: [
        { status: 200, body: prime },
        { status: 200, body: max },
      ],
    },
    "/library/agents",
  );

  for (const [from, to] of [
    ["Atlas", "Atlas Prime"],
    ["Atlas Prime", "Atlas Max"],
  ] as const) {
    const form = await editFromRow(from);
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: to } });
    fireEvent.click(within(form).getByRole("button", { name: "Review changes" }));
    fireEvent.click(
      within(await screen.findByRole("dialog", { name: "Review changes" })).getByRole("button", { name: "Save" }),
    );

    expect(await screen.findByRole("listitem", { name: to })).toBeVisible();
    expect(screen.queryByRole("listitem", { name: from })).toBeNull();
  }
});

// fails if: New agent's empty Add capabilities links someone who is not an Owner to Library pages they get Page not
// found on, or leaves an Owner without the links (#647)
it.each([
  ["owner", ["Library → Skills", "Library → Tools"]],
  ["member", []],
] as const)("as %s, New agent's empty Add capabilities links to the Library only for an Owner", async (role, links) => {
  renderApp(
    { ...EDITOR_ROUTES, "/api/me": { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role } } } },
    "/library/agents/new",
  );

  const form = await screen.findByRole("form", { name: "Create new agent" });
  fireEvent.click(await within(form).findByRole("button", { name: "Add capabilities" }));
  const catalogDialog = await screen.findByRole("dialog", { name: "Add capabilities" });
  expect(
    within(catalogDialog)
      .queryAllByRole("link")
      .map((link) => link.textContent),
  ).toEqual(links);
});
