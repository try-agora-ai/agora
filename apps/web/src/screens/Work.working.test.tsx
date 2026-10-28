import { act, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { ROOM_A, ROOM_B, renderApp, roomDetail, SIGNED_IN } from "@/testing/render-app.tsx";

const listed = (agentWorking: boolean) => ({
  status: 200,
  body: { rooms: [ROOM_A, { ...ROOM_B, agentWorking }] },
});

// fails if: the HTTP mark or the working notice is discarded, or a lost notice stays stale after reconnecting.
it("another Room starts and finishes live and recovers a lost finish on reconnection", async () => {
  const { live, api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": [listed(false), listed(true), listed(false), listed(true), listed(false)],
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [`/api/rooms/${ROOM_A.id}/events`]: { status: 200, body: { events: [], lastSeq: 0 } },
    },
    `/rooms/${ROOM_A.id}`,
  );
  await screen.findByRole("heading", { name: ROOM_A.name });
  await waitFor(() => expect(live.opened).toHaveLength(1));
  act(() => live.latest().emit("ready", { rooms: [{ roomId: ROOM_A.id, lastSeq: 0 }] }));
  expect(screen.queryByRole("img", { name: "Agent working" })).toBeNull();
  act(() => live.latest().emit("room.attention", { roomId: ROOM_B.id, kind: "working" }));
  expect(await screen.findByRole("img", { name: "Agent working" })).toBeVisible();
  act(() => live.latest().emit("room.attention", { roomId: ROOM_B.id, kind: "working" }));
  await waitFor(() => expect(screen.queryByRole("img", { name: "Agent working" })).toBeNull());
  act(() => live.latest().emit("room.attention", { roomId: ROOM_B.id, kind: "working" }));
  expect(await screen.findByRole("img", { name: "Agent working" })).toBeVisible();
  act(() => {
    live.latest().drop();
    live.realtime.reconnectNow();
  });
  await waitFor(() => expect(live.opened).toHaveLength(2));
  act(() => live.latest().emit("ready", { rooms: [{ roomId: ROOM_A.id, lastSeq: 0 }] }));
  await waitFor(() => expect(screen.queryByRole("img", { name: "Agent working" })).toBeNull());
  expect(api.requests.filter((request) => request === "GET /api/rooms")).toHaveLength(5);
});
