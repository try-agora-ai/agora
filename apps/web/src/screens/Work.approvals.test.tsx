import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { ROOM_A, ROOM_B, renderApp, roomDetail, SIGNED_IN } from "@/testing/render-app.tsx";

const listed = (pending: number) => ({
  status: 200,
  body: {
    rooms: [
      { ...ROOM_A, access: "member", pendingApprovals: 0 },
      { ...ROOM_B, access: "member", pendingApprovals: pending, mentioned: true },
    ],
  },
});

// fails if: a decision between the initial list and the first live subscription leaves Approval needed behind
it("the first ready reconciles an approval decided while the Room connection was opening", async () => {
  const { live, api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": [listed(1), listed(0)],
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [`/api/rooms/${ROOM_A.id}/events`]: { status: 200, body: { events: [], lastSeq: 0 } },
    },
    `/rooms/${ROOM_A.id}`,
  );
  expect(await screen.findByRole("img", { name: "Approval needed" })).toBeVisible();
  await waitFor(() => expect(live.opened).toHaveLength(1));
  // The decision committed before this connection subscribed: no room.attention can be replayed.
  act(() => live.latest().emit("ready", { rooms: [{ roomId: ROOM_A.id, lastSeq: 0 }] }));
  await waitFor(() => expect(screen.queryByRole("img", { name: "Approval needed" })).toBeNull());
  expect(api.requests.filter((call) => call === "GET /api/rooms")).toHaveLength(2);
});

// fails if: an older pending snapshot can restore the mark after the decision triggers a newer list read
it.each(["before", "after"] as const)(
  "a pending list arriving %s the decided list cannot restore Approval needed",
  async (order) => {
    const pending = Promise.withResolvers<ReturnType<typeof listed>>();
    const decided = Promise.withResolvers<ReturnType<typeof listed>>();
    const { live, api } = renderApp(
      {
        "/api/me": SIGNED_IN,
        "/api/rooms": [listed(1), pending.promise, decided.promise],
        [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
        [`/api/rooms/${ROOM_A.id}/events`]: { status: 200, body: { events: [], lastSeq: 0 } },
      },
      `/rooms/${ROOM_A.id}`,
    );
    expect(await screen.findByRole("img", { name: "Approval needed" })).toBeVisible();
    await waitFor(() => expect(live.opened).toHaveLength(1));
    act(() => window.dispatchEvent(new Event("focus")));
    act(() => live.latest().emit("room.attention", { roomId: ROOM_B.id, kind: "approvals" }));
    expect(api.requests.filter((call) => call === "GET /api/rooms")).toHaveLength(3);
    if (order === "before") await act(async () => pending.resolve(listed(1)));
    await act(async () => decided.resolve(listed(0)));
    await waitFor(() => expect(screen.queryByRole("img", { name: "Approval needed" })).toBeNull());
    if (order === "after") await act(async () => pending.resolve(listed(1)));
    expect(screen.queryByRole("img", { name: "Approval needed" })).toBeNull();
  },
);
// fails if: pendingApprovals is discarded, room.attention is ignored, or the mark survives a decision
it("Approval needed appears and disappears live for another Room without exposing the request", async () => {
  const { live, api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": [listed(0), listed(1), listed(0)],
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [`/api/rooms/${ROOM_A.id}/events`]: { status: 200, body: { events: [], lastSeq: 0 } },
    },
    `/rooms/${ROOM_A.id}`,
  );
  await screen.findByRole("heading", { name: ROOM_A.name });
  await waitFor(() => expect(live.opened).toHaveLength(1));
  expect(screen.queryByRole("img", { name: "Approval needed" })).toBeNull();
  act(() => live.latest().emit("room.attention", { roomId: ROOM_B.id, kind: "approvals" }));
  expect(await screen.findByRole("img", { name: "Approval needed" })).toBeVisible();
  const link = screen.getByRole("link", { name: /Design team/ });
  expect(within(link).queryByRole("img", { name: "Mentioned" })).toBeNull();
  expect(link).not.toHaveTextContent("Linear");
  expect(link).not.toHaveTextContent("create_issue");
  act(() => live.latest().emit("room.attention", { roomId: ROOM_B.id, kind: "approvals" }));
  await waitFor(() => expect(screen.queryByRole("img", { name: "Approval needed" })).toBeNull());
  expect(api.requests.filter((call) => call === "GET /api/rooms")).toHaveLength(3);
});

// fails if: a suspended Room displays a stale pending count, or its private history is requested
it("a Room already listed as suspended has no approval mark and never loads its conversation", async () => {
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": { status: 200, body: { rooms: [{ id: ROOM_B.id, name: ROOM_B.name, access: "suspended" }] } },
    },
    "/",
  );
  fireEvent.click(await screen.findByRole("link", { name: "Design team No access" }));
  expect(await screen.findByRole("heading", { name: "No access" })).toBeVisible();
  expect(screen.queryByRole("img", { name: "Approval needed" })).toBeNull();
  expect(screen.queryByRole("log")).toBeNull();
  expect(api.requests).not.toContain(`GET /api/rooms/${ROOM_B.id}/events`);
});

// fails if: an attention notice lost during a disconnect leaves the sidebar stale after reconnection
it("reconnecting reads the pending approvals again even with a Room open", async () => {
  const { live, api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": [listed(1), listed(1), listed(0)],
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [`/api/rooms/${ROOM_A.id}/events`]: { status: 200, body: { events: [], lastSeq: 0 } },
    },
    `/rooms/${ROOM_A.id}`,
  );
  expect(await screen.findByRole("img", { name: "Approval needed" })).toBeVisible();
  await waitFor(() => expect(live.opened).toHaveLength(1));
  act(() => live.latest().emit("ready", { rooms: [{ roomId: ROOM_A.id, lastSeq: 0 }] }));
  expect(api.requests.filter((call) => call === "GET /api/rooms")).toHaveLength(2);
  act(() => {
    live.latest().drop();
    live.realtime.reconnectNow();
  });
  await waitFor(() => expect(live.opened).toHaveLength(2));
  act(() => live.latest().emit("ready", { rooms: [{ roomId: ROOM_A.id, lastSeq: 0 }] }));
  await waitFor(() => expect(screen.queryByRole("img", { name: "Approval needed" })).toBeNull());
});

// fails if: reconnecting after browser offline/online without an EventSource error keeps a stale approval mark
it("browser offline and online reconcile approvals at the next ready without an EventSource error", async () => {
  const { live, api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": [listed(1), listed(1), listed(0)],
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [`/api/rooms/${ROOM_A.id}/events`]: { status: 200, body: { events: [], lastSeq: 0 } },
    },
    `/rooms/${ROOM_A.id}`,
  );
  expect(await screen.findByRole("img", { name: "Approval needed" })).toBeVisible();
  await waitFor(() => expect(live.opened).toHaveLength(1));
  act(() => live.latest().emit("ready", { rooms: [{ roomId: ROOM_A.id, lastSeq: 0 }] }));
  expect(api.requests.filter((call) => call === "GET /api/rooms")).toHaveLength(2);
  act(() => window.dispatchEvent(new Event("offline")));
  act(() => window.dispatchEvent(new Event("online")));
  await waitFor(() => expect(live.opened).toHaveLength(2));
  act(() => live.latest().emit("ready", { rooms: [{ roomId: ROOM_A.id, lastSeq: 0 }] }));
  await waitFor(() => expect(screen.queryByRole("img", { name: "Approval needed" })).toBeNull());
  expect(api.requests.filter((call) => call === "GET /api/rooms")).toHaveLength(3);
});
