import type { AgentResponse } from "@agora/contracts";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { AgentCatalog } from "./agent-catalog.tsx";

const ADA = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4", name: "Ada Lovelace" };
const MODELS = { status: 200, body: { models: [{ id: "gpt-5", name: "GPT-5", provider: "openai" }] } };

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
  ...overrides,
});

const ATLAS = agent("d1", "Atlas");
const SCOUT = agent("d2", "Scout", { description: "Finds the sources" });
const OLD_ATLAS = agent("d3", "Atlas", { archived: true, description: "The first Atlas" });

function renderCatalog(routes: Parameters<typeof fakeApiFetch>[0]) {
  const api = fakeApiFetch({ "/api/agents/models": MODELS, ...routes });
  render(
    <AgentCatalog
      client={createApiClient({ fetch: api.fetch })}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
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
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Archived" }));
  fireEvent.click(screen.getByRole("tab", { name: "Archived" }));
  await waitFor(() => expect(names("Archived agents")).toEqual(["Atlas"]));
});

// fails if: archiving leaves the agent in Workspace, or the confirmation is skipped
it("archiving after the confirmation moves the agent to Archived", async () => {
  const api = renderCatalog({
    "/api/agents": { status: 200, body: { agents: [ATLAS, SCOUT], canCreate: true } },
    [`POST /api/agents/${ATLAS.id}/archive`]: { status: 200, body: { ...ATLAS, archived: true } },
  });

  await waitFor(() => expect(names("Workspace agents")).toEqual(["Atlas", "Scout"]));
  fireEvent.click(within(screen.getByRole("listitem", { name: "Atlas" })).getByRole("button", { name: "Archive" }));
  fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Archive" }));

  await waitFor(() => expect(names("Workspace agents")).toEqual(["Scout"]));
  expect(api.requests).toContain(`POST /api/agents/${ATLAS.id}/archive`);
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

  fireEvent.mouseDown(await screen.findByRole("tab", { name: "Archived" }));
  fireEvent.click(screen.getByRole("tab", { name: "Archived" }));
  fireEvent.click(await screen.findByRole("button", { name: "Restore" }));
  const dialog = await screen.findByRole("dialog", { name: "Choose a new name" });
  fireEvent.change(within(dialog).getByRole("textbox", { name: "Name" }), { target: { value: "Atlas Classic" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Restore" }));

  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Choose a new name" })).toBeNull());
  expect(api.bodies.at(-1)).toEqual({ name: "Atlas Classic" });
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Workspace" }));
  fireEvent.click(screen.getByRole("tab", { name: "Workspace" }));
  await waitFor(() => expect(names("Workspace agents")).toEqual(["Atlas", "Atlas Classic"]));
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
  fireEvent.click(within(screen.getByRole("listitem", { name: "Atlas" })).getByRole("button", { name: "Archive" }));

  const dialog = screen.getByRole("alertdialog");
  expect(
    await within(dialog).findByText(
      "It stops answering mentions in Launch, Board and 2 other Rooms you're not in. It stays in those Rooms, marked Archived, and restoring it brings it back in the same Rooms.",
    ),
  ).toBeVisible();
});
