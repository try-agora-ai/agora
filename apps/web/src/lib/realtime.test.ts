import type { RoomEvent } from "@agora/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FakeEventSource } from "@/testing/fake-event-source.ts";
import { createRealtime, type RealtimeStatus } from "./realtime.ts";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "queueMicrotask"] });
});
afterEach(() => {
  vi.useRealTimers();
});

const ROOM_A = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const ROOM_B = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c2";

const event = (seq: number): RoomEvent => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
  type: "message.posted",
  author: { type: "user", id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4" },
  payload: { text: `message ${seq}` },
  createdAt: "2026-10-02T10:00:00.000Z",
});

let opened: FakeEventSource[] = [];
let open: (url: string) => FakeEventSource;
const last = () => {
  const source = opened.at(-1);
  if (!source) throw new Error("no connection was opened");
  return source;
};
const query = (source: FakeEventSource) => new URL(source.url, "http://web.test").searchParams.getAll("room");

function follower(position: number | undefined) {
  const received: number[] = [];
  let ended = 0;
  let at = position;
  return {
    received,
    ended: () => ended,
    moveTo(seq: number) {
      at = seq;
    },
    handlers: {
      position: () => at,
      event: (e: RoomEvent) => received.push(e.seq),
      ended: () => {
        ended += 1;
      },
    },
  };
}

beforeEach(() => {
  opened = [];
  open = (url) => {
    const source = new FakeEventSource(url);
    opened.push(source);
    return source;
  };
});

// fails if: a tab opens one connection per Room, or a connection does not carry each Room's position
it("one connection per tab follows every Room, each with its position, and reopens when the Rooms change", async () => {
  const realtime = createRealtime({ open });
  const a = follower(4);
  const b = follower(undefined);

  realtime.follow(ROOM_A, a.handlers);
  await vi.advanceTimersByTimeAsync(0);
  expect(opened).toHaveLength(1);
  expect(last().url.startsWith("/api/realtime?")).toBe(true);
  expect(query(last())).toEqual([`${ROOM_A}:4`]);

  realtime.follow(ROOM_B, b.handlers);
  await vi.advanceTimersByTimeAsync(0);

  expect(opened).toHaveLength(2);
  expect(opened[0]?.closed).toBe(true);
  expect(query(last())).toEqual([`${ROOM_A}:4`, ROOM_B]);
});

// fails if: an event goes to the wrong Room, or the status does not say the connection is open
it("each event goes to the Room it belongs to, and the connection is open once ready arrives", async () => {
  const realtime = createRealtime({ open });
  const statuses: RealtimeStatus[] = [];
  realtime.onStatus((status) => statuses.push(status));
  const a = follower(0);
  const b = follower(0);
  realtime.follow(ROOM_A, a.handlers);
  realtime.follow(ROOM_B, b.handlers);
  await vi.advanceTimersByTimeAsync(0);

  last().emit("ready", { rooms: [] });
  last().emit("room.event", { roomId: ROOM_B, event: event(1) }, "1");
  last().emit("room.event", { roomId: ROOM_A, event: event(7) }, "7");

  expect(statuses).toEqual(["connecting", "open"]);
  expect(a.received).toEqual([7]);
  expect(b.received).toEqual([1]);
});

// fails if: a dropped connection is not reopened, reopens at once in a loop, or forgets where each Room was
it("a dropped connection reconnects on its own with growing waits and the position each Room reached", async () => {
  const realtime = createRealtime({ open });
  const statuses: RealtimeStatus[] = [];
  realtime.onStatus((status) => statuses.push(status));
  const a = follower(4);
  realtime.follow(ROOM_A, a.handlers);
  await vi.advanceTimersByTimeAsync(0);
  last().emit("ready", { rooms: [] });
  a.moveTo(9);

  last().drop();
  expect(last().closed).toBe(true);
  expect(statuses.at(-1)).toBe("offline");
  await vi.advanceTimersByTimeAsync(999);
  expect(opened).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(opened).toHaveLength(2);
  expect(query(last())).toEqual([`${ROOM_A}:9`]);

  last().drop();
  await vi.advanceTimersByTimeAsync(1_999);
  expect(opened).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(opened).toHaveLength(3);

  last().emit("ready", { rooms: [] });
  last().drop();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(opened).toHaveLength(4);
  expect(statuses).toEqual([
    "connecting",
    "open",
    "offline",
    "connecting",
    "offline",
    "connecting",
    "open",
    "offline",
    "connecting",
  ]);
});

// fails if: a Room the person left is subscribed again on the next connection
it("a Room the server ended is told so and not followed again", async () => {
  const realtime = createRealtime({ open });
  const a = follower(0);
  const b = follower(0);
  realtime.follow(ROOM_A, a.handlers);
  realtime.follow(ROOM_B, b.handlers);
  await vi.advanceTimersByTimeAsync(0);

  last().emit("room.ended", { roomId: ROOM_B, reason: "not_a_member" });
  last().drop();
  await vi.advanceTimersByTimeAsync(1_000);

  expect(b.ended()).toBe(1);
  expect(query(last())).toEqual([`${ROOM_A}:0`]);
});

// fails if: a tab with no Room open keeps a connection, or keeps reconnecting it
it("when the last Room stops being followed, the connection closes and is not reopened", async () => {
  const realtime = createRealtime({ open });
  const stop = realtime.follow(ROOM_A, follower(0).handlers);
  await vi.advanceTimersByTimeAsync(0);

  stop();
  await vi.advanceTimersByTimeAsync(60_000);

  expect(opened).toHaveLength(1);
  expect(last().closed).toBe(true);
});
