import type { RoomEvent } from "@agora/contracts";
import { act, renderHook } from "@testing-library/react";
import { Profiler } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { ownTimers } from "@/testing/own-timers.ts";
import { useRoomLog } from "./use-room-log.ts";

const ROOM = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const event = (seq: number): RoomEvent => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
  type: "message.posted",
  author: { type: "user", id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4" },
  payload: { text: `message ${seq}` },
  createdAt: "2026-10-02T10:00:00.000Z",
});

afterEach(() => vi.useRealTimers());

async function opened(through: number | null = 101) {
  vi.useFakeTimers();
  const api = fakeApiFetch({
    [`GET /api/rooms/${ROOM}/events`]: { status: 200, body: { events: [event(1)], lastSeq: 1 } },
  });
  const client = createApiClient({ fetch: api.fetch });
  const live = fakeRealtime();
  let commits = 0;
  const hook = renderHook(
    () =>
      useRoomLog({
        client,
        realtime: live.realtime,
        roomId: ROOM,
        openedAtSeq: 1,
        failureText: () => "Could not reach Agora.",
        onSignedOut: () => undefined,
        onRefused: () => undefined,
        onEnded: () => undefined,
      }),
    {
      wrapper: ({ children }) => (
        <Profiler id="log" onRender={() => commits++}>
          {children}
        </Profiler>
      ),
    },
  );
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(hook.result.current.history.kind).toBe("loaded");
  expect(live.opened).toHaveLength(1);
  act(() => live.latest().emit("ready", { rooms: [{ roomId: ROOM, lastSeq: 1 }] }));
  act(() => live.latest().drop());
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  act(() => live.latest().emit("ready", { rooms: through === null ? [] : [{ roomId: ROOM, lastSeq: through }] }));
  commits = 0;
  return { ...hook, api, live, commits: () => commits };
}

// fails if: queued events keep a timer alive, or read a gap after the Room has closed
it("closing the Room cancels its queued batch before it reads a gap", async () => {
  const room = await opened();
  const timers = ownTimers();
  timers.run(() => {
    act(() => room.live.latest().emit("room.event", { roomId: ROOM, event: event(3) }));
    room.unmount();
  });
  await vi.advanceTimersByTimeAsync(0);

  // The batch's deadline, cleared as the Room closes.
  expect(timers.scheduled()).toEqual([50]);
  expect(timers.pending()).toBe(0);
  await vi.advanceTimersByTimeAsync(100);
  expect(room.api.requests).toEqual([`GET /api/rooms/${ROOM}/events`]);
});

// fails if: separate realtime tasks commit the Room log once per event instead of once per batch
it("100 realtime deliveries after reconnect in one frame produce one log commit", async () => {
  const room = await opened();
  for (let seq = 2; seq <= 101; seq++) {
    await act(async () => {
      room.live.latest().emit("room.event", { roomId: ROOM, event: event(seq) });
      await vi.advanceTimersByTimeAsync(0);
    });
  }
  await act(() => vi.advanceTimersByTimeAsync(5));

  expect(room.commits()).toBe(1);
  expect(room.result.current.events).toHaveLength(101);
  expect(room.result.current.events.at(-1)?.seq).toBe(101);
  expect(room.api.requests).toEqual([`GET /api/rooms/${ROOM}/events`]);
});

// fails if: the hook loses ready's replay boundary and adds a timer after the complete lightweight replay
it("a replay with an advertised end commits without waiting for another timer", async () => {
  const room = await opened();
  for (let seq = 2; seq <= 101; seq++) {
    await act(async () => {
      room.live.latest().emit("room.event", { roomId: ROOM, event: event(seq) });
      await vi.advanceTimersByTimeAsync(0);
    });
  }

  expect(room.result.current.events).toHaveLength(101);
  expect(room.commits()).toBe(1);
});

// fails if: a ready without this Room leaves every live delivery waiting for the fallback timer
it("a Room omitted from ready resumes live events without a batch timer", async () => {
  const room = await opened(null);
  await act(async () => {
    room.live.latest().emit("room.event", { roomId: ROOM, event: event(2) });
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(room.result.current.events.map((item) => item.seq)).toEqual([1, 2]);
  expect(room.commits()).toBe(1);
});
