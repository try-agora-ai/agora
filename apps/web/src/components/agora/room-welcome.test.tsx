import { RoomWelcomeBody } from "@agora/contracts";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { writes } from "@/testing/requests.ts";
import { roomAs } from "@/testing/web-fixtures.ts";
import { RoomView } from "./room-view.tsx";

// #1411 (ADR-0171): Settings → "Welcome new members", the team Room's switch for its lead agent's welcome.

const ADA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4",
  name: "Ada",
  email: "ada@example.com",
  photoVersion: null,
};
const ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const PM = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const WELCOME = `/api/rooms/${ROOM_ID}/welcome`;

const room = (canChangeWelcome: boolean) => ({
  id: ROOM_ID,
  name: "Product",
  createdAt: "2026-10-02T10:00:00.000Z",
  members: [{ userId: ADA.id, name: ADA.name, role: "admin" as const }],
  agents: [{ agentId: PM, name: "PM", archived: false }],
  turnTaking: "natural" as const,
  canChangeTurnTaking: true,
  welcomeNewMembers: true,
  canChangeWelcome,
});

function renderRoom(routes: Parameters<typeof fakeApiFetch>[0], canChangeWelcome = true) {
  const api = fakeApiFetch({
    [`/api/rooms/${ROOM_ID}/agent-knowledge`]: { status: 200, body: { agents: [] } },
    ...routes,
  });
  render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({ fetch: api.fetch })}
      realtime={fakeRealtime().realtime}
      room={roomAs(room(canChangeWelcome), ADA.id)}
      workspaceName="Acme"
      user={ADA}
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
  await within(panel).findByRole("region", { name: "Agents in the conversation" });
  return panel;
}

// fails if: the admin's switch does not send the welcome off, or the switch does not show it as saved
it("an admin of a team Room turns the welcome of new members off, and the switch shows it", async () => {
  const api = renderRoom({ [`PUT ${WELCOME}`]: { status: 200, body: { welcomeNewMembers: false } } });

  const panel = await openSettings();
  const section = within(panel).getByRole("region", { name: "Welcome new members" });
  const toggle = within(section).getByRole("switch", { name: "Welcome new members" });
  expect(toggle).toBeChecked();
  fireEvent.click(toggle);

  await waitFor(() => expect(toggle).not.toBeChecked());
  expect(writes(api.requests)).toEqual([`PUT ${WELCOME}`]);
  expect(RoomWelcomeBody.parse(api.bodies.at(-1))).toEqual({ welcomeNewMembers: false });
});

// fails if: a refusal is not shown, or the switch moves although nothing was saved
it("shows why the welcome was not switched, and keeps it as it was", async () => {
  renderRoom({
    [`PUT ${WELCOME}`]: {
      status: 403,
      body: { type: "about:blank", status: 403, code: "forbidden", title: "Forbidden", detail: "Only admins can." },
    },
  });

  const panel = await openSettings();
  const toggle = within(panel).getByRole("switch", { name: "Welcome new members" });
  fireEvent.click(toggle);

  expect(await within(panel).findByRole("alert")).toHaveTextContent("Only admins can.");
  expect(toggle).toBeChecked();
});

// fails if: a Room the person cannot switch the welcome of (not a team Room, or not an admin) shows the switch
it("shows no welcome switch to whoever cannot change it", async () => {
  renderRoom({}, false);

  const panel = await openSettings();

  expect(within(panel).queryByRole("region", { name: "Welcome new members" })).toBeNull();
});
