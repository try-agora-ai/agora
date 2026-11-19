import { RenameRoomBody } from "@agora/contracts";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { roomAs } from "@/testing/web-fixtures.ts";
import { RoomView } from "./room-view.tsx";

// Renaming a Room (#115, item 4): an admin renames it in place in Room settings (#420); every member follows the log.

const ADA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4",
  name: "Ada Lovelace",
  email: "ada@example.com",
  photoVersion: null,
};
const BEA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6",
  name: "Bea Souza",
  email: "bea@example.com",
  photoVersion: null,
};
const ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const ROOM = {
  id: ROOM_ID,
  name: "General",
  createdAt: "2026-10-02T10:00:00.000Z",
  members: [
    { userId: ADA.id, name: ADA.name, role: "admin" as const },
    { userId: BEA.id, name: BEA.name, role: "member" as const },
  ],
};

const EVENTS = `/api/rooms/${ROOM_ID}/events`;
const RENAME = `PATCH /api/rooms/${ROOM_ID}`;
const EMPTY = { status: 200, body: { events: [], lastSeq: 0 } };
const COLLECTIONS = `/api/rooms/${ROOM_ID}/collections`;
const TOOLS = `/api/rooms/${ROOM_ID}/tools`;
const ATTENTION = `/api/rooms/${ROOM_ID}/runs/attention`;
const renamed = (seq: number, name: string) => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
  type: "room.renamed",
  author: { type: "user", id: ADA.id },
  payload: { name },
  createdAt: "2026-10-02T10:00:00.000Z",
});

function renderRoom(routes: Parameters<typeof fakeApiFetch>[0], user: typeof ADA) {
  // #821: every other read of the panel has an answer: a failed one shows the same text as a rename that failed, and a
  // test waiting for that text would go on while the rename is still saving.
  const api = fakeApiFetch({
    [COLLECTIONS.replace(/collections$/, "knowledge")]: { status: 200, body: { brought: [], required: [] } },
    [COLLECTIONS]: { status: 200, body: { collections: [] } },
    [TOOLS]: { status: 200, body: { tools: [], canManageTools: false } },
    [ATTENTION]: { status: 200, body: { runs: [] } },
    ...routes,
  });
  const live = fakeRealtime();
  const names: string[] = [];
  render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({ fetch: api.fetch })}
      realtime={live.realtime}
      room={roomAs(ROOM, user.id)}
      workspaceName="Acme"
      user={user}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
      onRenamed={(name) => names.push(name)}
    />,
  );
  return { ...api, live, names };
}

async function renameTo(name: string) {
  fireEvent.click(await screen.findByRole("button", { name: "General" }));
  const panel = await screen.findByRole("complementary", { name: "Room details" });
  fireEvent.click(within(panel).getByRole("button", { name: "Settings" }));
  fireEvent.click(within(panel).getByRole("button", { name: "Rename Room" }));
  const field = within(panel).getByRole("textbox", { name: "Room name" });
  expect(field).toHaveValue("General");
  fireEvent.change(field, { target: { value: name } });
  fireEvent.click(within(panel).getByRole("button", { name: "Save" }));
  return panel;
}

// fails if: an admin cannot rename the Room, the request is wrong, or the new name does not reach the header and list
it("an admin renames the Room in Room settings, and the header, the conversation and the list follow", async () => {
  // #821: the answer is held, so the heading is on screen with the old name when it comes, as on a loaded machine.
  const answer = Promise.withResolvers<{ status: number; body: unknown }>();
  const api = renderRoom({ [EVENTS]: EMPTY, [RENAME]: answer.promise }, ADA);

  await renameTo("Acme team");
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("General");
  await act(async () => answer.resolve({ status: 201, body: renamed(1, "Acme team") }));

  expect(await screen.findByRole("heading", { level: 1, name: "Acme team" })).toBeVisible();
  expect(await screen.findByRole("note")).toHaveTextContent("Ada Lovelace renamed the Room to Acme team");
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Room name" })).toBeNull());
  expect(
    RenameRoomBody.array()
      .parse(api.bodies)
      .map((body) => body.name),
  ).toEqual(["Acme team"]);
  await waitFor(() => expect(api.names).toEqual(["Acme team"]));
});

// fails if: a member who is not an admin is offered the rename
it("a member who is not an admin does not see Rename Room", async () => {
  renderRoom({ [EVENTS]: EMPTY }, BEA);

  fireEvent.click(await screen.findByRole("button", { name: "General" }));

  const panel = await screen.findByRole("complementary", { name: "Room details" });
  fireEvent.click(within(panel).getByRole("button", { name: "Settings" }));
  expect(within(panel).queryByRole("button", { name: "Rename Room" })).toBeNull();
});

// fails if: a refusal of the API closes the field or changes the name on screen
it("a refused rename keeps the field open with the reason, and the name stays", async () => {
  renderRoom(
    {
      [EVENTS]: EMPTY,
      [RENAME]: {
        status: 403,
        body: {
          type: "about:blank",
          title: "Forbidden",
          status: 403,
          code: "forbidden",
          detail: "Only admins of the Room can rename it.",
        },
      },
    },
    ADA,
  );

  const panel = await renameTo("Acme team");

  expect(await within(panel).findByText("Only admins of the Room can rename it.")).toBeVisible();
  expect(within(panel).getByRole("textbox", { name: "Room name" })).toHaveValue("Acme team");
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("General");
});

// fails if: a member does not see a rename made by someone else while the Room is open
it("a rename by an admin reaches a member with the Room open, without reloading", async () => {
  const { live, names } = renderRoom({ [EVENTS]: EMPTY }, BEA);
  await waitFor(() => expect(live.opened.length).toBeGreaterThan(0));
  const source = live.latest();
  act(() => source.emit("ready", { rooms: [] }));

  act(() => source.emit("room.event", { roomId: ROOM_ID, event: renamed(1, "Acme team") }, "1"));

  expect(await screen.findByRole("heading", { level: 1, name: "Acme team" })).toBeVisible();
  expect(await screen.findByRole("note")).toHaveTextContent("Ada Lovelace renamed the Room to Acme team");
  await waitFor(() => expect(names).toEqual(["Acme team"]));
});

/** Types `name` in the open rename field and saves it. */
function saveIn(panel: HTMLElement, name: string) {
  fireEvent.change(within(panel).getByRole("textbox", { name: "Room name" }), { target: { value: name } });
  fireEvent.click(within(panel).getByRole("button", { name: "Save" }));
}

// fails if: a retry of the same name after a lost answer goes with a new eventId, which could rename twice
it.each([new TypeError("Failed to fetch"), { status: 503, body: {} }])(
  "saving the same name again after a lost answer resends it with the same eventId (%j)",
  async (failure) => {
    const api = renderRoom(
      { [EVENTS]: EMPTY, [RENAME]: [failure, { status: 201, body: renamed(1, "Acme team") }] },
      ADA,
    );

    const panel = await renameTo("Acme team");
    expect(await within(panel).findByText("Could not reach Agora.")).toBeVisible();
    saveIn(panel, "Acme team");

    expect(await screen.findByRole("heading", { level: 1, name: "Acme team" })).toBeVisible();
    const [first, again] = RenameRoomBody.array().parse(api.bodies);
    expect(again?.eventId).toBe(first?.eventId);
  },
);

// fails if: a new name after a lost answer goes with the eventId of the first, and the server answers with the first
it("saving a different name after a lost answer sends it with a new eventId", async () => {
  const api = renderRoom(
    {
      [EVENTS]: EMPTY,
      [RENAME]: [new TypeError("Failed to fetch"), { status: 201, body: renamed(1, "Second name") }],
    },
    ADA,
  );

  const panel = await renameTo("First name");
  expect(await within(panel).findByText("Could not reach Agora.")).toBeVisible();
  saveIn(panel, "Second name");

  expect(await screen.findByRole("heading", { level: 1, name: "Second name" })).toBeVisible();
  const sent = RenameRoomBody.array().parse(api.bodies);
  expect(sent.map((body) => body.name)).toEqual(["First name", "Second name"]);
  expect(sent[1]?.eventId).not.toBe(sent[0]?.eventId);
});
