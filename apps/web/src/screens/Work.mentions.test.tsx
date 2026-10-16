import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { ROOM_A, ROOM_B, renderApp, roomDetail, SIGNED_IN } from "../testing/render-app.tsx";

const listed = (mentionedB: boolean) => ({
  status: 200,
  body: { rooms: [ROOM_A, { ...ROOM_B, mentioned: mentionedB }] },
});
const message = (seq: number) => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
  type: "message.posted",
  author: { type: "user", id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b9" },
  payload: { text: `message ${seq}` },
  createdAt: "2026-10-02T10:00:00.000Z",
});
const NO_CONTENT = { status: 204, body: null };

/** The Rooms of the sidebar that show the "@" of a mention. */
const marked = () =>
  within(screen.getByRole("list", { name: "Rooms" }))
    .getAllByRole("link")
    .filter((link) => within(link).queryByText("@") !== null)
    .map((link) => link.getAttribute("href"));

// fails if: the list does not show "@" beside a Room with a mention the person has not seen
it("a Room with a mention not seen yet shows @ beside its name, and the others do not", async () => {
  renderApp({ "/api/me": SIGNED_IN, "/api/rooms": listed(true) });

  expect(await screen.findByRole("link", { name: "Design team, mentioned" })).toBeVisible();
  expect(marked()).toEqual([`/rooms/${ROOM_B.id}`]);
});

// fails if: opening the Room does not clear the mark, or does not tell the API up to which seq it was seen
it("opening the Room clears the @ and marks it read up to its last message", async () => {
  const { api } = renderApp({
    "/api/me": SIGNED_IN,
    "/api/rooms": listed(true),
    [`/api/rooms/${ROOM_B.id}`]: roomDetail(ROOM_B),
    [`/api/rooms/${ROOM_B.id}/events`]: { status: 200, body: { events: [message(1), message(2)], lastSeq: 2 } },
    [`POST /api/rooms/${ROOM_B.id}/read`]: NO_CONTENT,
  });

  fireEvent.click(await screen.findByRole("link", { name: "Design team, mentioned" }));

  expect(await screen.findByText("message 2")).toBeVisible();
  expect(marked()).toEqual([]);
  await waitFor(() => expect(api.requests).toContain(`POST /api/rooms/${ROOM_B.id}/read`));
  expect(api.bodies).toContainEqual({ seq: 2 });
});

// fails if: a mention arriving through the realtime connection needs a reload to show
it("with another Room open, a mention arriving live shows the @ without reloading", async () => {
  const { live } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": listed(false),
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [`/api/rooms/${ROOM_A.id}/events`]: { status: 200, body: { events: [], lastSeq: 0 } },
    },
    `/rooms/${ROOM_A.id}`,
  );
  await screen.findByRole("heading", { level: 1, name: "Product launch" });
  await waitFor(() => expect(live.opened).toHaveLength(1));
  expect(marked()).toEqual([]);

  act(() => live.latest().emit("room.mentioned", { roomId: ROOM_B.id }));

  expect(await screen.findByRole("link", { name: "Design team, mentioned" })).toBeVisible();
  // A mention in the Room already open and visible is seen at once: no mark.
  act(() => live.latest().emit("room.mentioned", { roomId: ROOM_A.id }));
  expect(marked()).toEqual([`/rooms/${ROOM_B.id}`]);
});
