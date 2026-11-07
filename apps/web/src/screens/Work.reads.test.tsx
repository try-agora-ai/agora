import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ownTimers } from "@/testing/own-timers.ts";
import { openSidebarArea } from "@/testing/sidebar-area.ts";
import { ROOM_B, renderApp, roomDetail, SIGNED_IN } from "../testing/render-app.tsx";

const READ = `POST /api/rooms/${ROOM_B.id}/read`;
const NO_CONTENT = { status: 204, body: null };
const message = (seq: number) => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
  type: "message.posted",
  author: { type: "user", id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b9" },
  payload: { text: `message ${seq}` },
  createdAt: "2026-10-02T10:00:00.000Z",
});

async function openRoom(read: Parameters<typeof renderApp>[0][string] = NO_CONTENT) {
  const app = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": { status: 200, body: { rooms: [ROOM_B] } },
      [`/api/rooms/${ROOM_B.id}`]: roomDetail(ROOM_B),
      [`/api/rooms/${ROOM_B.id}/events`]: { status: 200, body: { events: [], lastSeq: 0 } },
      [READ]: read,
      "/api/agents": { status: 200, body: { agents: [], canCreate: true } },
    },
    `/rooms/${ROOM_B.id}`,
  );
  await screen.findByRole("textbox", { name: "Message" });
  await act(async () => undefined);
  vi.useFakeTimers();
  return { ...app, reads: () => app.api.requests.filter((request) => request === READ) };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

// fails if: every delivered event sends a read instead of coalescing the highest seq after the burst.
it("100 consecutive events send at most two reads ending at the highest seq", async () => {
  const app = await openRoom();
  for (let seq = 1; seq <= 100; seq++) {
    await act(async () => app.live.latest().emit("room.event", { roomId: ROOM_B.id, event: message(seq) }));
    await act(() => vi.advanceTimersByTimeAsync(5));
  }
  await act(() => vi.advanceTimersByTimeAsync(2_000));
  expect(app.reads().length).toBeLessThanOrEqual(2);
  expect(app.api.bodies.at(-1)).toEqual({ seq: 100 });
});

// fails if: reads happen per event, or a single message is never sent after the pause.
it("a single message sends one read after a one second pause and is not sent twice", async () => {
  const app = await openRoom();
  await act(async () => app.live.latest().emit("room.event", { roomId: ROOM_B.id, event: message(1) }));
  await act(() => vi.advanceTimersByTimeAsync(999));
  expect(app.reads()).toHaveLength(0);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(app.reads()).toHaveLength(1);
  expect(app.api.bodies).toEqual([{ seq: 1 }]);
  await act(() => vi.advanceTimersByTimeAsync(2_000));
  expect(app.reads()).toHaveLength(1);
});

// fails if: the timer is anchored to the first event instead of restarting after the latest event.
it("each visible event restarts the pause before sending the highest seq", async () => {
  const app = await openRoom();
  await act(async () => app.live.latest().emit("room.event", { roomId: ROOM_B.id, event: message(1) }));
  await act(() => vi.advanceTimersByTimeAsync(900));
  await act(async () => app.live.latest().emit("room.event", { roomId: ROOM_B.id, event: message(2) }));
  await act(() => vi.advanceTimersByTimeAsync(999));
  expect(app.reads()).toHaveLength(0);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(app.api.bodies).toEqual([{ seq: 2 }]);
});

// fails if: leaving the Room or hiding the tab discards the pending read.
it.each(["leave", "hide"])("%s sends the pending read before the pause expires", async (action) => {
  const app = await openRoom();
  await act(async () => app.live.latest().emit("room.event", { roomId: ROOM_B.id, event: message(1) }));
  expect(app.reads()).toHaveLength(0);
  if (action === "hide") {
    await act(async () => {
      vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
      document.dispatchEvent(new Event("visibilitychange"));
    });
  } else await openSidebarArea("Library");
  expect(app.reads()).toHaveLength(1);
  expect(app.api.bodies).toEqual([{ seq: 1 }]);
});

// fails if: leaving loses a queued flush, or hiding waits for the in-flight response before sending the newer seq.
it.each([
  ["leave", 204],
  ["hide", 204],
  ["leave", 503],
  ["hide", 503],
])("%s during an in-flight read preserves the newer seq across its %i response", async (action, status) => {
  const reply = Promise.withResolvers<typeof NO_CONTENT>();
  const app = await openRoom([reply.promise, NO_CONTENT]);
  await act(async () => app.live.latest().emit("room.event", { roomId: ROOM_B.id, event: message(1) }));
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  expect(app.reads()).toHaveLength(1);
  await act(async () => app.live.latest().emit("room.event", { roomId: ROOM_B.id, event: message(2) }));
  if (action === "hide") {
    await act(async () => {
      vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
      document.dispatchEvent(new Event("visibilitychange"));
    });
  } else await openSidebarArea("Library");
  expect(app.reads()).toHaveLength(action === "hide" ? 2 : 1);
  if (action === "hide") expect(app.api.keepaliveRequests).toEqual([READ]);
  await act(async () => reply.resolve({ status, body: null }));
  expect(app.reads()).toHaveLength(2);
  expect(app.api.bodies).toEqual([{ seq: 1 }, { seq: 2 }]);
  await act(() => vi.advanceTimersByTimeAsync(20_000));
  expect(app.reads()).toHaveLength(2);
});

// fails if: pagehide waits for the active request, sends the wrong seq, lacks keepalive, or repeats the same flush.
it("pagehide immediately sends the highest pending seq with keepalive once while a read is in flight", async () => {
  const reply = Promise.withResolvers<typeof NO_CONTENT>();
  const exitReply = Promise.withResolvers<typeof NO_CONTENT>();
  const app = await openRoom([reply.promise, exitReply.promise]);
  await act(async () => app.live.latest().emit("room.event", { roomId: ROOM_B.id, event: message(1) }));
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  await act(async () => app.live.latest().emit("room.event", { roomId: ROOM_B.id, event: message(2) }));
  await act(async () => window.dispatchEvent(new Event("pagehide")));
  expect(app.api.bodies).toEqual([{ seq: 1 }, { seq: 2 }]);
  expect(app.api.keepaliveRequests).toEqual([READ]);
  await act(async () => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("pagehide"));
  });
  await act(async () => exitReply.resolve(NO_CONTENT));
  await act(async () => reply.resolve(NO_CONTENT));
  expect(app.reads()).toHaveLength(2);
  expect(app.api.keepaliveRequests).toEqual([READ]);
});

// fails if: a fast exit response unlocks regular reads while an earlier read is still outstanding.
it("a keepalive response does not unlock normal reads before the earlier request finishes", async () => {
  const reply = Promise.withResolvers<typeof NO_CONTENT>();
  const app = await openRoom([reply.promise, NO_CONTENT, NO_CONTENT]);
  await act(async () => app.live.latest().emit("room.event", { roomId: ROOM_B.id, event: message(1) }));
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  await act(async () => app.live.latest().emit("room.event", { roomId: ROOM_B.id, event: message(2) }));
  await act(async () => window.dispatchEvent(new Event("pagehide")));
  expect(app.api.bodies).toEqual([{ seq: 1 }, { seq: 2 }]);
  await act(async () => app.live.latest().emit("room.event", { roomId: ROOM_B.id, event: message(3) }));
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  expect(app.api.bodies).toEqual([{ seq: 1 }, { seq: 2 }]);
  await act(async () => reply.resolve(NO_CONTENT));
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  expect(app.api.bodies).toEqual([{ seq: 1 }, { seq: 2 }, { seq: 3 }]);
});

// fails if: pagehide still reaches a Room already unmounted and starts another request from its abandoned state.
it("leaving a Room removes its pagehide listener while the outstanding read finishes", async () => {
  const reply = Promise.withResolvers<typeof NO_CONTENT>();
  const app = await openRoom([reply.promise, NO_CONTENT]);
  await act(async () => app.live.latest().emit("room.event", { roomId: ROOM_B.id, event: message(1) }));
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  await act(async () => app.live.latest().emit("room.event", { roomId: ROOM_B.id, event: message(2) }));
  await act(async () => cleanup());
  await act(async () => window.dispatchEvent(new Event("pagehide")));
  expect(app.api.bodies).toEqual([{ seq: 1 }]);
  await act(async () => reply.resolve(NO_CONTENT));
  expect(app.api.bodies).toEqual([{ seq: 1 }, { seq: 2 }]);
  expect(app.api.keepaliveRequests).toEqual([]);
});

// fails if: an event received in the background is flushed as read before the tab shows it.
it("hiding flushes only visible events and showing the tab reads the background events", async () => {
  const app = await openRoom();
  await act(async () => app.live.latest().emit("room.event", { roomId: ROOM_B.id, event: message(1) }));
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  expect(app.api.bodies).toEqual([{ seq: 1 }]);
  await act(async () => app.live.latest().emit("room.event", { roomId: ROOM_B.id, event: message(2) }));
  await act(() => vi.advanceTimersByTimeAsync(20_000));
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  expect(app.api.bodies).toEqual([{ seq: 1 }]);
  visibility.mockReturnValue("visible");
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  expect(app.api.bodies).toEqual([{ seq: 1 }, { seq: 2 }]);
});

// fails if: a refused read is acknowledged locally or its retry is accelerated or postponed.
it("a refused read stays pending until accepted and retries after ten seconds", async () => {
  const app = await openRoom([{ status: 503, body: null }, NO_CONTENT]);
  await act(async () => app.live.latest().emit("room.event", { roomId: ROOM_B.id, event: message(1) }));
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  expect(app.reads()).toHaveLength(1);
  await act(() => vi.advanceTimersByTimeAsync(9_999));
  expect(app.reads()).toHaveLength(1);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(app.api.bodies).toEqual([{ seq: 1 }, { seq: 1 }]);
  await act(() => vi.advanceTimersByTimeAsync(20_000));
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  expect(app.reads()).toHaveLength(2);
});

// fails if: an expired pause during an in-flight read loses the newer seq, or sends concurrent requests.
it("events arriving during a slow read are sent after its response and a pause", async () => {
  const reply = Promise.withResolvers<typeof NO_CONTENT>();
  const app = await openRoom([reply.promise, NO_CONTENT]);
  await act(async () => app.live.latest().emit("room.event", { roomId: ROOM_B.id, event: message(1) }));
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  await act(async () => app.live.latest().emit("room.event", { roomId: ROOM_B.id, event: message(2) }));
  await act(() => vi.advanceTimersByTimeAsync(2_000));
  expect(app.reads()).toHaveLength(1);
  await act(async () => reply.resolve(NO_CONTENT));
  expect(app.reads()).toHaveLength(1);
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  expect(app.api.bodies).toEqual([{ seq: 1 }, { seq: 2 }]);
});

// fails if: cleanup leaves a pause or schedules a retry when an outstanding request fails after exit.
it("unmount clears the pause and a late refusal leaves no retry running", async () => {
  const reply = Promise.withResolvers<typeof NO_CONTENT>();
  const app = await openRoom(reply.promise);
  const timers = ownTimers();
  // Awaited inside `run`: act flushes the effects in the callback its awaiter registers.
  await timers.run(async () => {
    await act(async () => app.live.latest().emit("room.event", { roomId: ROOM_B.id, event: message(1) }));
    await act(async () => cleanup());
  });
  expect(app.reads()).toHaveLength(1);
  // The pause after the event, cleared as Work leaves.
  expect(timers.scheduled()).toContain(1_000);
  expect(timers.pending()).toBe(0);
  // The read's answer resumes in the async chain that sent it, which `run` follows.
  await act(async () => reply.resolve({ status: 503, body: null }));
  expect(timers.pending()).toBe(0);
  await act(() => vi.advanceTimersByTimeAsync(20_000));
  expect(app.reads()).toHaveLength(1);
});
