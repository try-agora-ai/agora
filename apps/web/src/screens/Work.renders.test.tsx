import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { countRenders } from "@/testing/render-count.ts";
import { ROOM_A, ROOM_B, ROOMS, renderApp, roomDetail, SIGNED_IN, sidebar, USER } from "../testing/render-app.tsx";

// #467: a mention in another Room marks that Room in the sidebar, and leaves the open conversation as it is.

const message = (seq: number) => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
  type: "message.posted",
  author: { type: "user", id: USER.id },
  payload: { text: `Message ${seq}` },
  createdAt: "2026-10-02T10:00:00.000Z",
});

// fails if: a mention in another Room renders the messages of the open one again
it("a mention in another Room renders none of the open Room's messages", async () => {
  const { live } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": ROOMS,
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [`/api/rooms/${ROOM_A.id}/events`]: {
        status: 200,
        body: { events: Array.from({ length: 50 }, (_, index) => message(index + 1)), lastSeq: 50 },
      },
      [`/api/rooms/${ROOM_A.id}/knowledge`]: { status: 200, body: { brought: [], required: [] } },
      [`/api/rooms/${ROOM_A.id}/collections`]: { status: 200, body: { collections: [] } },
    },
    `/rooms/${ROOM_A.id}`,
  );
  expect(await screen.findByText("Message 50")).toBeVisible();
  await waitFor(() => expect(live.opened.length).toBeGreaterThan(0));
  const source = live.latest();
  act(() => source.emit("ready", { rooms: [] }));

  const counter = countRenders();
  act(() => source.emit("room.mentioned", { roomId: ROOM_B.id }));
  await act(async () => undefined);
  const counted = counter.stop();

  expect(await within(sidebar()).findByRole("link", { name: new RegExp(`^${ROOM_B.name}.*Mentioned`) })).toBeVisible();
  expect(counted.renders.MessageBubble ?? 0).toBe(0);
});
