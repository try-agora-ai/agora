import type { AgentResponse } from "@agora/contracts";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
  render(
    <AgentPage
      client={createApiClient({ fetch: api.fetch })}
      agentId={ID}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onBack={() => calls.push("back")}
      onEdit={() => calls.push("edit")}
      onOpenRoom={(roomId) => calls.push(`room ${roomId}`)}
    />,
  );
  return api;
}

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
  fireEvent.click(within(list).getByRole("link", { name: "Launch" }));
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
