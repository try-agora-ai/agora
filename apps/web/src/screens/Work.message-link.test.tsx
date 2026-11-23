import { screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { ROOM_B, renderApp, roomDetail, SIGNED_IN } from "../testing/render-app.tsx";

// #1233: a message's link opens its Room at that message; whoever cannot read the Room, and a seq the Room does not
// have, get the same "Room not found".

const NOT_FOUND = { status: 404, body: { type: "about:blank", title: "Not found", status: 404, code: "not_found" } };
const NOT_FOUND_TEXT =
  "This Room doesn't exist or you don't have access to it. If someone sent you a link, ask a Room admin to add you.";
const message = (seq: number) => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
  type: "message.posted",
  author: { type: "user", id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b9" },
  payload: { text: `message ${seq}` },
  createdAt: "2026-10-02T10:00:00.000Z",
});
const HISTORY = { status: 200, body: { events: [message(1), message(2), message(3)], lastSeq: 3 } };

function openLink(search: string, room: Parameters<typeof renderApp>[0][string]) {
  const path = `/rooms/${ROOM_B.id}${search}`;
  window.history.replaceState(null, "", path);
  return renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": { status: 200, body: { rooms: [ROOM_B] } },
      [`/api/rooms/${ROOM_B.id}`]: room,
      [`/api/rooms/${ROOM_B.id}/events`]: HISTORY,
      "/api/agents": { status: 200, body: { agents: [], canCreate: true } },
    },
    path,
  );
}

const withLastSeq = { ...roomDetail(ROOM_B), body: { ...roomDetail(ROOM_B).body, lastSeq: 3 } };

// fails if: a message's link does not open the Room at that message
it("a message's link opens the Room with that message marked", async () => {
  openLink("?message=2", withLastSeq);

  await screen.findByText("message 3");
  await waitFor(() => expect(document.querySelector('[data-highlighted="true"]')?.getAttribute("data-seq")).toBe("2"));
});

// fails if: a seq the Room does not have, or one that is no seq, shows something else than a Room the person cannot read
it.each([
  { name: "a seq past the Room's last", search: "?message=4", room: withLastSeq },
  { name: "something that is no seq", search: "?message=abc", room: withLastSeq },
  {
    name: "a Room the person cannot read (another Room's member, another workspace, not the pair of a direct message)",
    search: "?message=2",
    room: NOT_FOUND,
  },
])("$name shows Room not found", async ({ search, room }) => {
  openLink(search, room);

  expect(await screen.findByRole("heading", { level: 2, name: "Room not found" })).toBeVisible();
  expect(screen.getByText(NOT_FOUND_TEXT)).toBeVisible();
  expect(screen.queryByText("message 2")).toBeNull();
});
