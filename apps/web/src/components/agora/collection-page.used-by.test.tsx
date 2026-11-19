import type { CollectionResponse } from "@agora/contracts";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { CollectionPage } from "./collection-page.tsx";

// #758 (ADR-0082): a Collection's Used by also names the agents that know it now, those the person sees, and counts
// the others.

const SALES: CollectionResponse = {
  id: "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a4c1",
  name: "Sales playbook",
  audience: "restricted",
  description: "",
  items: [],
  createdAt: "2026-10-05T10:00:00.000Z",
  canManage: false,
  canManageContent: false,
  maintainers: [],
};
const PATH = `/api/collections/${SALES.id}`;
const ROOM = { id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a4d1", name: "Launch" };
const SCOUT = { id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a4e1", name: "Scout" };

function renderPage(rooms: unknown, agents: unknown) {
  render(
    <CollectionPage
      client={createApiClient({
        fetch: fakeApiFetch({
          [PATH]: { status: 200, body: SALES },
          [`${PATH}/agents`]: { status: 200, body: agents },
          [`${PATH}/rooms`]: { status: 200, body: rooms },
          [`${PATH}/people`]: { status: 200, body: { people: [] } },
          [`${PATH}/grants`]: { status: 200, body: { grants: [] } },
        }).fetch,
      })}
      collectionId={SALES.id}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onBack={() => undefined}
      onEdit={() => undefined}
      onRemoved={() => undefined}
      onOpenRoom={() => undefined}
    />,
  );
}

// fails if: Used by leaves out the agents that know the Collection, names one the person does not see, or does not
// count them with the Rooms
it("Used by names the agents that know the Collection and counts the ones the person does not see", async () => {
  renderPage({ rooms: [ROOM], otherRooms: 0 }, { agents: [SCOUT], otherAgents: 2 });

  fireEvent.mouseDown(await screen.findByRole("tab", { name: "Used by · 4" }), { button: 0 });
  const panel = await screen.findByRole("tabpanel", { name: /Used by/ });

  expect(within(panel).getByRole("list", { name: "Rooms with this Collection" })).toHaveTextContent("Launch");
  expect(within(panel).getByRole("list", { name: "Agents that know this Collection" })).toHaveTextContent("Scout");
  expect(within(panel).getByText("2 other agents you can't see")).toBeInTheDocument();
});

// fails if: a Collection only agents know reads as unused
it("a Collection in no Room that an agent knows is not said to be unused", async () => {
  renderPage({ rooms: [], otherRooms: 0 }, { agents: [SCOUT], otherAgents: 0 });

  fireEvent.mouseDown(await screen.findByRole("tab", { name: "Used by · 1" }), { button: 0 });
  const panel = await screen.findByRole("tabpanel", { name: /Used by/ });

  expect(within(panel).getByRole("list", { name: "Agents that know this Collection" })).toHaveTextContent("Scout");
  expect(within(panel).queryByText("Not in a Room yet")).toBeNull();
});
