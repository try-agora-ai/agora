import type { AgentResponse } from "@agora/contracts";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { AgentCatalog } from "./agent-catalog.tsx";

const ADA = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4", name: "Ada Lovelace" };

const agent = (id: string, name: string, overrides: Partial<AgentResponse> = {}): AgentResponse => ({
  id: `agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3${id}`,
  name,
  description: `${name} works in Rooms`,
  instructions: "Be brief.",
  model: { id: "gpt-5", name: "GPT-5" },
  version: 1,
  archived: false,
  createdBy: ADA,
  editedBy: ADA,
  canManage: true,
  tools: [],
  skills: [],
  ...overrides,
});

const ATLAS = agent("d1", "Atlas");
const SCOUT = agent("d2", "Scout", { description: "Finds the sources" });
const OLD_ATLAS = agent("d3", "Atlas", { archived: true, description: "The first Atlas" });

/** The agents whose editor the catalog opened (#431: a page, by its address). */
let edited: string[] = [];

function renderCatalog(routes: Parameters<typeof fakeApiFetch>[0]) {
  const api = fakeApiFetch(routes);
  edited = [];
  render(
    <AgentCatalog
      client={createApiClient({ fetch: api.fetch })}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onNew={() => undefined}
      onEdit={(agent) => edited.push(agent.name)}
    />,
  );
  return api;
}

const names = (list: string) =>
  within(screen.getByRole("list", { name: list }))
    .getAllByRole("listitem")
    .map((item) => item.getAttribute("aria-label"));

// fails if: an archived agent shows among the workspace's, or the search ignores the description
it("lists the active agents in Workspace, the archived in Archived, and searches the description too", async () => {
  renderCatalog({ "/api/agents": { status: 200, body: { agents: [ATLAS, SCOUT, OLD_ATLAS], canCreate: true } } });

  await waitFor(() => expect(names("Workspace agents")).toEqual(["Atlas", "Scout"]));
  fireEvent.change(screen.getByRole("searchbox", { name: "Search agents" }), { target: { value: "sources" } });
  expect(names("Workspace agents")).toEqual(["Scout"]);
  fireEvent.change(screen.getByRole("searchbox", { name: "Search agents" }), { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Archived" }));
  await waitFor(() => expect(names("Archived agents")).toEqual(["Atlas"]));
});

// fails if: the filters say they are tabs, which control no panel, or do not say which one is chosen (#479)
it("the catalogs are a group of pressed buttons, not tabs", async () => {
  renderCatalog({ "/api/agents": { status: 200, body: { agents: [ATLAS, OLD_ATLAS], canCreate: true } } });
  const filters = await screen.findByRole("group", { name: "Agent catalogs" });
  const pressed = () =>
    within(filters)
      .getAllByRole("button")
      .map((button) => `${button.textContent} ${button.getAttribute("aria-pressed")}`);

  expect(screen.queryByRole("tab")).toBeNull();
  expect(pressed()).toEqual(["Workspace true", "Archived false"]);
  fireEvent.click(within(filters).getByRole("button", { name: "Archived" }));
  expect(pressed()).toEqual(["Workspace false", "Archived true"]);
});

// fails if: an agent of the catalog wears the face of a person (#88: People / Avatar, Kind=Agent)
it("each agent of the catalog shows the agent avatar", async () => {
  renderCatalog({ "/api/agents": { status: 200, body: { agents: [ATLAS, SCOUT], canCreate: true } } });

  await waitFor(() => expect(names("Workspace agents")).toEqual(["Atlas", "Scout"]));
  const kinds = within(screen.getByRole("list", { name: "Workspace agents" }))
    .getAllByRole("listitem")
    .map((item) => item.querySelector("[data-slot=avatar]")?.getAttribute("data-kind"));
  expect(kinds).toEqual(["agent", "agent"]);
});

// fails if: the row's name hides its description from a screen reader, or says more than the agent's name (#637)
it("a screen reader hears each agent's row by its name, described by what the agent does", async () => {
  renderCatalog({ "/api/agents": { status: 200, body: { agents: [ATLAS, SCOUT], canCreate: true } } });

  const row = await screen.findByRole("listitem", { name: "Scout" });
  const open = within(row).getAllByRole("button")[0];
  expect(open).toHaveAccessibleName("Scout");
  expect(open).toHaveAccessibleDescription("Finds the sources");
});

// fails if: archiving leaves the agent in Workspace, or the confirmation is skipped
it("archiving after the confirmation moves the agent to Archived", async () => {
  const api = renderCatalog({
    "/api/agents": { status: 200, body: { agents: [ATLAS, SCOUT], canCreate: true } },
    [`POST /api/agents/${ATLAS.id}/archive`]: { status: 200, body: { ...ATLAS, archived: true } },
  });

  await waitFor(() => expect(names("Workspace agents")).toEqual(["Atlas", "Scout"]));
  fireEvent.pointerDown(screen.getByRole("button", { name: "Actions for Atlas" }), { button: 0, ctrlKey: false });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Archive" }));
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Archive" }));

  await waitFor(() => expect(names("Workspace agents")).toEqual(["Scout"]));
  expect(api.requests).toContain(`POST /api/agents/${ATLAS.id}/archive`);
});

// fails if: a failed archive shows its error outside the confirmation too, or leaves it on the page once closed
it("a failed archive says so in the confirmation only, and closing it leaves no error behind", async () => {
  renderCatalog({
    "/api/agents": { status: 200, body: { agents: [ATLAS, SCOUT], canCreate: true } },
    [`POST /api/agents/${ATLAS.id}/archive`]: new TypeError("Failed to fetch"),
  });

  await waitFor(() => expect(names("Workspace agents")).toEqual(["Atlas", "Scout"]));
  fireEvent.pointerDown(screen.getByRole("button", { name: "Actions for Atlas" }), { button: 0, ctrlKey: false });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Archive" }));
  const dialog = await screen.findByRole("alertdialog", { name: "Archive Atlas?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Archive" }));

  expect(await within(dialog).findByText("Could not reach Agora.")).toBeVisible();
  expect(screen.getAllByText("Could not reach Agora.")).toHaveLength(1);
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(screen.queryByText("Could not reach Agora.")).toBeNull();
});

// fails if: a restore refused for a taken name gives up instead of asking for a new one, or ignores the new one
it("restoring an agent whose name was taken asks for a new name and restores it with that name", async () => {
  const api = renderCatalog({
    "/api/agents": { status: 200, body: { agents: [ATLAS, OLD_ATLAS], canCreate: true } },
    [`POST /api/agents/${OLD_ATLAS.id}/restore`]: [
      {
        status: 409,
        body: {
          type: "about:blank",
          title: "The name is taken",
          status: 409,
          code: "agent_name_taken",
          detail: "name: Another agent in this workspace has this name.",
        },
      },
      { status: 200, body: { ...OLD_ATLAS, name: "Atlas Classic", archived: false, version: 2 } },
    ],
  });

  fireEvent.click(screen.getByRole("button", { name: "Archived" }));
  fireEvent.pointerDown(await screen.findByRole("button", { name: "Actions for Atlas" }), {
    button: 0,
    ctrlKey: false,
  });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Restore" }));
  const dialog = await screen.findByRole("dialog", { name: "Choose a new name" });
  fireEvent.change(within(dialog).getByRole("textbox", { name: "Name" }), { target: { value: "Atlas Classic" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Restore" }));

  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Choose a new name" })).toBeNull());
  expect(api.bodies.at(-1)).toEqual({ name: "Atlas Classic" });
  fireEvent.click(screen.getByRole("button", { name: "Workspace" }));
  await waitFor(() => expect(names("Workspace agents")).toEqual(["Atlas", "Atlas Classic"]));
});

// fails if: Edit and Archive are not in the row menu, or Edit does not open the agent's editor
it("Edit and Archive are in the row menu", async () => {
  renderCatalog({ "/api/agents": { status: 200, body: { agents: [ATLAS, SCOUT], canCreate: true } } });

  const atlas = await screen.findByRole("listitem", { name: "Atlas" });
  expect(within(atlas).queryByRole("button", { name: "Archive" })).toBeNull();
  fireEvent.pointerDown(within(atlas).getByRole("button", { name: "Actions for Atlas" }), {
    button: 0,
    ctrlKey: false,
  });

  const menu = await screen.findByRole("menu");
  expect(
    within(menu)
      .getAllByRole("menuitem")
      .map((item) => item.textContent),
  ).toEqual(["Edit", "Archive"]);
  fireEvent.click(within(menu).getByRole("menuitem", { name: "Edit" }));
  expect(edited).toEqual(["Atlas"]);
});

// fails if: a person who may not manage the agent gets the row menu
it("a person who may not manage the agent gets no row menu", async () => {
  renderCatalog({
    "/api/agents": { status: 200, body: { agents: [{ ...ATLAS, canManage: false }], canCreate: false } },
  });

  const atlas = await screen.findByRole("listitem", { name: "Atlas" });
  expect(within(atlas).queryByRole("button", { name: "Actions for Atlas" })).toBeNull();
});

// fails if: a person who may not manage an archived agent gets the row menu, and its Restore, in Archived
it("a person who may not manage an archived agent gets no Restore in Archived", async () => {
  renderCatalog({
    "/api/agents": {
      status: 200,
      body: { agents: [ATLAS, { ...OLD_ATLAS, canManage: false }], canCreate: false },
    },
  });

  await waitFor(() => expect(names("Workspace agents")).toEqual(["Atlas"]));
  fireEvent.click(screen.getByRole("button", { name: "Archived" }));
  await waitFor(() => expect(names("Archived agents")).toEqual(["Atlas"]));
  const archived = within(screen.getByRole("list", { name: "Archived agents" })).getByRole("listitem", {
    name: "Atlas",
  });
  expect(within(archived).queryByRole("button", { name: "Actions for Atlas" })).toBeNull();
});

// fails if: a search that finds nothing offers no way back to the whole list
it("a search that finds nothing says so and Clear search brings the list back", async () => {
  renderCatalog({ "/api/agents": { status: 200, body: { agents: [ATLAS, SCOUT], canCreate: true } } });
  await waitFor(() => expect(names("Workspace agents")).toEqual(["Atlas", "Scout"]));

  fireEvent.change(screen.getByRole("searchbox", { name: "Search agents" }), { target: { value: "budget" } });
  expect(screen.getByRole("heading", { name: "No agents found" })).toBeVisible();
  expect(screen.getByText("No matching agents in Workspace. Try another name or purpose.")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));

  expect(screen.getByRole("searchbox", { name: "Search agents" })).toHaveValue("");
  expect(names("Workspace agents")).toEqual(["Atlas", "Scout"]);
});

// fails if: the profile has no Edit or Archive at its foot, or they do not lead to the editor and the confirmation
it("the profile ends in Archive and Edit, which open the confirmation and the editor", async () => {
  renderCatalog({ "/api/agents": { status: 200, body: { agents: [ATLAS], canCreate: true } } });

  fireEvent.click(await screen.findByRole("button", { name: "Atlas" }));
  let profile = await screen.findByRole("dialog", { name: "Atlas" });
  fireEvent.click(within(profile).getByRole("button", { name: "Archive" }));
  expect(await screen.findByRole("alertdialog", { name: "Archive Atlas?" })).toBeVisible();
  fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

  fireEvent.click(screen.getByRole("button", { name: "Atlas" }));
  profile = await screen.findByRole("dialog", { name: "Atlas" });
  fireEvent.click(within(profile).getByRole("button", { name: "Edit" }));
  await waitFor(() => expect(edited).toEqual(["Atlas"]));
});

// fails if: an archived agent's profile does not say it is archived or offers no Restore
it("an archived agent's profile is marked Archived and ends in Restore", async () => {
  const api = renderCatalog({
    "/api/agents": { status: 200, body: { agents: [OLD_ATLAS], canCreate: true } },
    [`POST /api/agents/${OLD_ATLAS.id}/restore`]: { status: 200, body: { ...OLD_ATLAS, archived: false } },
  });
  fireEvent.click(screen.getByRole("button", { name: "Archived" }));

  fireEvent.click(await screen.findByRole("button", { name: "Atlas" }));
  const profile = await screen.findByRole("dialog", { name: "Atlas" });
  expect(within(profile).getByText("Archived")).toBeVisible();
  expect(within(profile).queryByRole("button", { name: "Edit" })).toBeNull();
  fireEvent.click(within(profile).getByRole("button", { name: "Restore" }));

  await waitFor(() => expect(api.requests).toContain(`POST /api/agents/${OLD_ATLAS.id}/restore`));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Atlas" })).toBeNull());
});

// fails if: a person who may not manage the agent sees the profile's actions
it("a person who may not manage the agent sees the profile without actions", async () => {
  renderCatalog({
    "/api/agents": { status: 200, body: { agents: [{ ...ATLAS, canManage: false }], canCreate: false } },
  });

  fireEvent.click(await screen.findByRole("button", { name: "Atlas" }));
  const profile = await screen.findByRole("dialog", { name: "Atlas" });
  expect(within(profile).queryByRole("button", { name: "Edit" })).toBeNull();
  expect(within(profile).queryByRole("button", { name: "Archive" })).toBeNull();
});

// fails if: the confirmation does not name the Rooms the agent is in, or names one the person cannot see
it("the archive confirmation names the Rooms the agent is in that the person sees, and counts the others", async () => {
  renderCatalog({
    "/api/agents": { status: 200, body: { agents: [ATLAS, SCOUT], canCreate: true } },
    [`/api/agents/${ATLAS.id}/rooms`]: {
      status: 200,
      body: {
        rooms: [
          { id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1", name: "Launch" },
          { id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c2", name: "Board" },
        ],
        otherRooms: 2,
      },
    },
  });

  await waitFor(() => expect(names("Workspace agents")).toEqual(["Atlas", "Scout"]));
  fireEvent.pointerDown(screen.getByRole("button", { name: "Actions for Atlas" }), { button: 0, ctrlKey: false });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Archive" }));

  const dialog = await screen.findByRole("alertdialog");
  expect(
    await within(dialog).findByText(
      "It stops answering mentions in Launch, Board and 2 other Rooms you're not in. It stays in those Rooms, marked Archived, and restoring it brings it back in the same Rooms.",
    ),
  ).toBeVisible();
});

const count = () => screen.getByRole("status").textContent;

// fails if: "New agent" shows to a person the API does not let create agents, or the Library heading is missing (#424)
it.each([
  { who: "an Owner or a member with can_manage_agents", canCreate: true, newAgent: 1 },
  { who: "a member without it", canCreate: false, newAgent: 0 },
])("the Library heading offers New agent to $who only", async ({ canCreate, newAgent }) => {
  renderCatalog({ "/api/agents": { status: 200, body: { agents: [ATLAS], canCreate } } });

  expect(await screen.findByRole("heading", { level: 1, name: "Agents" })).toBeVisible();
  expect(screen.getByText("Find and manage agents in your workspace.")).toBeVisible();
  expect(screen.queryAllByRole("button", { name: "New agent" })).toHaveLength(newAgent);
});

// fails if: the count does not follow the filter and the search
it("the filters and the search change the list and the count", async () => {
  renderCatalog({ "/api/agents": { status: 200, body: { agents: [ATLAS, SCOUT, OLD_ATLAS], canCreate: true } } });

  await waitFor(() => expect(count()).toBe("2 agents"));
  fireEvent.change(screen.getByRole("searchbox", { name: "Search agents" }), { target: { value: "sources" } });
  expect(count()).toBe("1 agent");
  fireEvent.click(screen.getByRole("button", { name: "Clear catalog search" }));
  expect(screen.getByRole("searchbox", { name: "Search agents" })).toHaveValue("");
  fireEvent.click(screen.getByRole("button", { name: "Archived" }));
  await waitFor(() => expect(names("Archived agents")).toEqual(["Atlas"]));
  expect(count()).toBe("1 agent");
});

// fails if: an archived agent's Restore is not in its row menu, as the approved Library row draws it
it("an archived agent is restored from its row menu", async () => {
  const api = renderCatalog({
    "/api/agents": { status: 200, body: { agents: [OLD_ATLAS], canCreate: true } },
    [`POST /api/agents/${OLD_ATLAS.id}/restore`]: { status: 200, body: { ...OLD_ATLAS, archived: false } },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Archived" }));

  fireEvent.pointerDown(await screen.findByRole("button", { name: "Actions for Atlas" }), {
    button: 0,
    ctrlKey: false,
  });
  const menu = await screen.findByRole("menu");
  expect(
    within(menu)
      .getAllByRole("menuitem")
      .map((item) => item.textContent),
  ).toEqual(["Restore"]);
  fireEvent.click(within(menu).getByRole("menuitem", { name: "Restore" }));

  await waitFor(() => expect(api.requests).toContain(`POST /api/agents/${OLD_ATLAS.id}/restore`));
});

// fails if: an empty workspace does not show the approved empty state and its count (#423)
it("a workspace without agents says so and counts 0 agents", async () => {
  renderCatalog({ "/api/agents": { status: 200, body: { agents: [], canCreate: false } } });

  expect(await screen.findByRole("heading", { name: "No agents yet" })).toBeVisible();
  expect(screen.getByText("Nothing to show here yet.")).toBeVisible();
  expect(count()).toBe("0 agents");
});

// fails if: a failed reading does not show the approved error state, or keeps the count of a list it never read
it("a failed reading says the agents could not load, without a count, and Try again reads them", async () => {
  renderCatalog({
    "/api/agents": [
      { status: 503, body: {} },
      { status: 200, body: { agents: [ATLAS], canCreate: true } },
    ],
  });

  const alert = await screen.findByRole("alert");
  expect(within(alert).getByRole("heading", { name: "Couldn’t load agents" })).toBeVisible();
  expect(within(alert).getByText("Could not reach Agora. Your data is unchanged.")).toBeVisible();
  expect(screen.queryByRole("status")).toBeNull();
  fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(count()).toBe("1 agent"));
});

// fails if: the reading flashes a skeleton at once, or never shows one when it is slow (#111)
it("a slow reading is busy at once and draws three skeleton rows only after a second", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  try {
    const held = Promise.withResolvers<{ status: number; body: unknown }>();
    const { container } = render(
      <AgentCatalog
        client={createApiClient({ fetch: fakeApiFetch({ "/api/agents": held.promise }).fetch })}
        failureText={() => "Could not reach Agora."}
        onSignedOut={() => undefined}
        onNew={() => undefined}
        onEdit={() => undefined}
      />,
    );

    expect(screen.getByRole("status", { name: "Loading agents" }).closest("[aria-busy=true]")).not.toBeNull();
    expect(container.querySelectorAll("[data-library-skeleton] > div")).toHaveLength(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(container.querySelectorAll("[data-library-skeleton] > div")).toHaveLength(3);
  } finally {
    vi.useRealTimers();
  }
});
