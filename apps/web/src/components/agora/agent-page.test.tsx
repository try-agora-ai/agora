import type { AgentResponse } from "@agora/contracts";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { AgentPage } from "./agent-page.tsx";

const ID = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const LAUNCH = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a1a1";
const ATLAS: AgentResponse = {
  id: ID,
  name: "Atlas",
  description: "Summarizes the Room",
  instructions: "Be brief.",
  model: { id: "gpt-5", name: "GPT-5" },
  version: 3,
  archived: false,
  createdBy: { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b1", name: "Ada Lovelace" },
  editedBy: { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b9", name: null },
  canManage: true,
  tools: [{ id: "tool_0199e5c2-7f3a-7b4c-8d5e-6f708192a8c1", name: "Linear" }],
  skills: [{ id: "skill_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1", name: "Customer research", archived: false }],
  collections: [],
  hiddenCollectionCount: 0,
};
const ROOMS = {
  rooms: [
    { id: LAUNCH, name: "Launch" },
    { id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a1a2", name: "Board" },
  ],
  otherRooms: 1,
};

let calls: string[] = [];

function renderPage(routes: Parameters<typeof fakeApiFetch>[0]) {
  calls = [];
  const api = fakeApiFetch({
    [`/api/agents/${ID}`]: { status: 200, body: ATLAS },
    [`/api/agents/${ID}/rooms`]: { status: 200, body: ROOMS },
    ...routes,
  });
  const client = createApiClient({ fetch: api.fetch });
  const page = (agentId: string) => (
    <AgentPage
      client={client}
      agentId={agentId}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => calls.push("signed out")}
      onBack={() => calls.push("back")}
      onEdit={() => calls.push("edit")}
      onOpenRoom={(roomId) => calls.push(`room ${roomId}`)}
    />
  );
  const { rerender } = render(page(ID));
  return { api, show: (agentId: string) => rerender(page(agentId)) };
}

const problem = (status: number) => ({
  status,
  body: { type: "about:blank", title: "No", status, code: status === 401 ? "unauthenticated" : "service_unavailable" },
});

const openTab = (name: RegExp) => {
  fireEvent.mouseDown(screen.getByRole("tab", { name }));
  fireEvent.click(screen.getByRole("tab", { name }));
};

// fails if: the page leaves out the model, the version as "v3" (audit finding 13), who made and last changed the agent,
// its instructions, Tools or Skills, or Edit and All agents do not lead where they say
it("Info shows the agent's model, version, authors, instructions, Tools and Skills", async () => {
  renderPage({});

  expect(await screen.findByRole("heading", { level: 1, name: "Atlas" })).toBeVisible();
  expect(screen.getByText("Summarizes the Room")).toBeVisible();
  const info = screen.getByRole("tabpanel", { name: "Info" });
  for (const text of ["GPT-5", "v3", "Ada Lovelace", "A former member", "Be brief.", "Linear", "Customer research"]) {
    expect(within(info).getByText(text)).toBeVisible();
  }
  expect(
    within(info)
      .getAllByRole("heading", { level: 2 })
      .map((heading) => heading.textContent),
  ).toEqual(["Instructions", "Tools", "Skills"]);
  expect(screen.queryByText("Archived")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  fireEvent.click(screen.getByRole("button", { name: "All agents" }));
  expect(calls).toEqual(["edit", "back"]);
});

// fails if: Used by does not name the Rooms the person sees, names none it should count, counts wrong, or a Room does
// not open
it("Used by names the Rooms the person sees, counts the others, and opens a Room", async () => {
  renderPage({});
  await screen.findByRole("tab", { name: "Used by · 3" });

  openTab(/^Used by/);
  const list = screen.getByRole("list", { name: "Rooms with this agent" });
  expect(
    within(list)
      .getAllByRole("link")
      .map((link) => link.textContent),
  ).toEqual(["Launch", "Board"]);
  expect(within(list).getByRole("link", { name: "Launch" })).toHaveAttribute("href", `/rooms/${LAUNCH}`);
  expect(screen.getByText("1 other Room you're not in")).toBeVisible();
  // The page opens the Room itself: the browser does not follow the link.
  expect(fireEvent.click(within(list).getByRole("link", { name: "Launch" }))).toBe(false);
  expect(calls).toEqual([`room ${LAUNCH}`]);
});

// fails if: Used by of an agent only in Rooms the person is not in says nothing, or counts them in the singular
it("Used by of an agent only in others' Rooms counts them", async () => {
  renderPage({ [`/api/agents/${ID}/rooms`]: { status: 200, body: { rooms: [], otherRooms: 2 } } });
  await screen.findByRole("tab", { name: "Used by · 2" });
  openTab(/^Used by/);
  expect(screen.getByText("2 other Rooms you're not in")).toBeVisible();
  expect(screen.queryByRole("list", { name: "Rooms with this agent" })).toBeNull();
  expect(screen.queryByText("Not in a Room yet")).toBeNull();
});

// fails if: Used by of an agent in no Room is blank, or counts Rooms that are not there
it("Used by of an agent in no Room says it is not in one", async () => {
  renderPage({ [`/api/agents/${ID}/rooms`]: { status: 200, body: { rooms: [], otherRooms: 0 } } });
  await screen.findByRole("tab", { name: "Used by · 0" });
  openTab(/^Used by/);
  expect(screen.getByText("Not in a Room yet")).toBeVisible();
  expect(screen.getByText("Add it to a Room from the Room.")).toBeVisible();
  expect(screen.queryByText(/other Room/)).toBeNull();
});

// fails if: a failed reading of the Rooms hides the page, or Try again does not read them again
it("a failed reading of Used by says so in its tab, and Try again reads it", async () => {
  renderPage({
    [`/api/agents/${ID}/rooms`]: [
      { status: 503, body: { type: "about:blank", title: "No", status: 503, code: "service_unavailable" } },
      { status: 200, body: ROOMS },
    ],
  });
  const tab = await screen.findByRole("tab", { name: "Used by" });
  expect(screen.getByRole("heading", { level: 1, name: "Atlas" })).toBeVisible();

  openTab(/^Used by/);
  expect(tab).toHaveAttribute("aria-selected", "true");
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("tab", { name: "Used by · 3" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

// fails if: an archived agent offers Edit, or is not marked Archived
it("an archived agent is marked Archived, without Edit", async () => {
  renderPage({ [`/api/agents/${ID}`]: { status: 200, body: { ...ATLAS, archived: true } } });
  expect(await screen.findByText("Archived")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
});

// fails if: who may not manage the agent sees Edit, or an agent without a description shows an empty line
it("a person who may not manage the agent sees its page without Edit", async () => {
  renderPage({ [`/api/agents/${ID}`]: { status: 200, body: { ...ATLAS, canManage: false, description: "" } } });
  expect(await screen.findByText("No description.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
});

// fails if: an agent the API does not find, as one of another workspace, shows anything but Page not found, or its
// sentence and button name different places (audit finding 12)
it("an agent the API does not find reads Page not found, back to Agents", async () => {
  renderPage({
    [`/api/agents/${ID}`]: {
      status: 404,
      body: { type: "about:blank", title: "Not found", status: 404, code: "not_found" },
    },
  });

  expect(await screen.findByText("Page not found")).toBeVisible();
  expect(screen.getByText("Check the address, or go back to Agents.")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Go to Agents" }));
  await waitFor(() => expect(calls).toEqual(["back"]));
});

// fails if: an agent without Tools or Skills shows their sections empty
it("an agent without Tools or Skills shows neither section", async () => {
  renderPage({ [`/api/agents/${ID}`]: { status: 200, body: { ...ATLAS, tools: [], skills: [] } } });
  const info = await screen.findByRole("tabpanel", { name: "Info" });
  expect(
    within(info)
      .getAllByRole("heading", { level: 2 })
      .map((heading) => heading.textContent),
  ).toEqual(["Instructions"]);
});

// fails if: while the agent is read the page shows an error, a failed reading does not say why with Try again, or
// Try again does not read the agent again
it("the page shows no error while it reads, says why a reading failed, and Try again reads it", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  renderPage({ [`/api/agents/${ID}`]: [held.promise, { status: 200, body: ATLAS }] });

  expect(screen.getByRole("button", { name: "All agents" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  held.resolve(problem(503));

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Couldn’t load the agentCould not reach Agora. Your data is unchanged.",
  );
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("heading", { level: 1, name: "Atlas" })).toBeVisible();
});

// fails if: a session that ended while reading the agent or its Rooms does not sign the person out
it.each([`/api/agents/${ID}`, `/api/agents/${ID}/rooms`])("a 401 on %s signs the person out", async (path) => {
  renderPage({ [path]: problem(401) });
  await waitFor(() => expect(calls).toEqual(["signed out"]));
});

// fails if: the page keeps reading the agent it opened with once it is given another
it("given another agent, the page reads that one and its Rooms", async () => {
  const other = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d9";
  const { api, show } = renderPage({
    [`/api/agents/${other}`]: { status: 200, body: { ...ATLAS, id: other, name: "Scout" } },
    [`/api/agents/${other}/rooms`]: { status: 200, body: { rooms: [], otherRooms: 0 } },
  });
  await screen.findByRole("heading", { level: 1, name: "Atlas" });

  show(other);
  await waitFor(() =>
    expect(api.requests).toEqual(
      expect.arrayContaining([`GET /api/agents/${other}`, `GET /api/agents/${other}/rooms`]),
    ),
  );
});

// fails if: leaving the page while the agent is read leaves its reading alive
it("leaving the page cancels the reading of the agent", async () => {
  const { api } = renderPage({ [`/api/agents/${ID}`]: Promise.withResolvers<never>().promise });
  await waitFor(() => expect(api.requests).toContain(`GET /api/agents/${ID}`));
  const index = api.requests.indexOf(`GET /api/agents/${ID}`);

  cleanup();
  expect(api.signals[index]?.aborted).toBe(true);
});
