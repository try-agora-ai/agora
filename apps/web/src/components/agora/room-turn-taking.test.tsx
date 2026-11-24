import { RoomTurnTakingBody } from "@agora/contracts";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { writes } from "@/testing/requests.ts";
import { roomAs } from "@/testing/web-fixtures.ts";
import { RoomView } from "./room-view.tsx";

// #1328 (ADR-0117): Settings → "Agents in the conversation", the Room's switch between agents that join a natural
// conversation and agents that answer only when called.

const ADA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4",
  name: "Ada",
  email: "ada@example.com",
  photoVersion: null,
};
const BEA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6",
  name: "Bea",
  email: "bea@example.com",
  photoVersion: null,
};
const ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const ATLAS = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const TURN_TAKING = `/api/rooms/${ROOM_ID}/turn-taking`;

const room = (canChangeTurnTaking: boolean) => ({
  id: ROOM_ID,
  name: "Product launch",
  createdAt: "2026-10-02T10:00:00.000Z",
  members: [
    { userId: ADA.id, name: ADA.name, role: "admin" as const },
    { userId: BEA.id, name: BEA.name, role: "member" as const },
  ],
  agents: [{ agentId: ATLAS, name: "Atlas", archived: false }],
  turnTaking: "natural" as const,
  canChangeTurnTaking,
});

function renderRoom(routes: Parameters<typeof fakeApiFetch>[0], user = ADA) {
  const api = fakeApiFetch({
    [`/api/rooms/${ROOM_ID}/agent-knowledge`]: { status: 200, body: { agents: [] } },
    ...routes,
  });
  render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({ fetch: api.fetch })}
      realtime={fakeRealtime().realtime}
      room={roomAs(room(user === ADA), user.id)}
      workspaceName="Acme"
      user={user}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
    />,
  );
  return api;
}

async function openSettings() {
  fireEvent.click(await screen.findByRole("button", { description: "Open Room details" }));
  const panel = await screen.findByRole("complementary", { name: "Room details" });
  fireEvent.click(within(panel).getByRole("button", { name: "Settings" }));
  return within(panel).findByRole("region", { name: "Agents in the conversation" });
}

// fails if: the admin's switch does not send "called_only", or the Room does not show the switch as saved
it("an admin turns the agents to answer only when called, and the switch shows it", async () => {
  const api = renderRoom({ [`PUT ${TURN_TAKING}`]: { status: 200, body: { turnTaking: "called_only" } } });

  const section = await openSettings();
  const toggle = within(section).getByRole("switch", { name: "Agents join the conversation on their own" });
  expect(toggle).toBeChecked();
  fireEvent.click(toggle);

  await waitFor(() => expect(toggle).not.toBeChecked());
  expect(writes(api.requests)).toEqual([`PUT ${TURN_TAKING}`]);
  expect(RoomTurnTakingBody.parse(api.bodies.at(-1))).toEqual({ turnTaking: "called_only" });
  expect(section).toHaveTextContent("Agents answer only when someone @mentions them or calls them by name.");
});

// fails if: a refusal is not shown, or the switch moves although nothing was saved
it("shows why the switch was not saved, and keeps it as it was", async () => {
  renderRoom({
    [`PUT ${TURN_TAKING}`]: {
      status: 403,
      body: { type: "about:blank", status: 403, code: "forbidden", title: "Forbidden", detail: "Only admins can." },
    },
  });

  const section = await openSettings();
  const toggle = within(section).getByRole("switch", { name: "Agents join the conversation on their own" });
  fireEvent.click(toggle);

  expect(await within(section).findByRole("alert")).toHaveTextContent("Only admins can.");
  expect(toggle).toBeChecked();
});

// fails if: a member who is not an admin can flip the switch
it("a member reads the switch but cannot change it", async () => {
  const api = renderRoom({}, BEA);

  const section = await openSettings();

  expect(within(section).getByRole("switch", { name: "Agents join the conversation on their own" })).toBeDisabled();
  expect(writes(api.requests)).toEqual([]);
});
