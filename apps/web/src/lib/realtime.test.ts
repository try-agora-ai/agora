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

const event = (seq: number): Extract<RoomEvent, { type: "message.posted" }> => ({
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

// fails if: the Room cannot finish its replay batch when ready's existing lastSeq has arrived
it("ready tells each Room where its replay ends without changing its cursor", async () => {
  const realtime = createRealtime({ open });
  const a = follower(4);
  const b = follower(2);
  const replay: number[] = [];
  realtime.follow(ROOM_A, { ...a.handlers, replay: (through: number) => replay.push(through) });
  realtime.follow(ROOM_B, b.handlers);
  await vi.advanceTimersByTimeAsync(0);

  last().emit("ready", {
    rooms: [
      { roomId: ROOM_A, lastSeq: 104 },
      { roomId: ROOM_B, lastSeq: 2 },
    ],
  });

  expect(replay).toEqual([104]);
  expect(a.received).toEqual([]);
  last().drop();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(query(last())).toEqual([`${ROOM_A}:4`, `${ROOM_B}:2`]);
});

// fails if: closing before ready leaves the client connecting forever, or recovery loses the Room's cursor
it("a stream closed before ready reconnects with backoff and recovers through the normal ready path", async () => {
  const realtime = createRealtime({ open });
  const statuses: RealtimeStatus[] = [];
  realtime.onStatus((status) => statuses.push(status));
  const a = follower(4);
  const unfollow = realtime.follow(ROOM_A, a.handlers);
  try {
    await vi.advanceTimersByTimeAsync(0);
    const first = last();
    first.drop();
    expect(first.closed).toBe(true);
    expect(statuses).toEqual(["connecting", "offline"]);
    await vi.advanceTimersByTimeAsync(999);
    expect(opened).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(opened).toHaveLength(2);
    expect(query(last())).toEqual([`${ROOM_A}:4`]);

    last().drop();
    await vi.advanceTimersByTimeAsync(1_999);
    expect(opened).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(opened).toHaveLength(3);
    expect(query(last())).toEqual([`${ROOM_A}:4`]);
    last().emit("ready", { rooms: [{ roomId: ROOM_A, lastSeq: 5 }] });
    last().emit("room.event", { roomId: ROOM_A, event: event(5) }, "5");
    expect(statuses).toEqual(["connecting", "offline", "connecting", "offline", "connecting", "open"]);
    expect(a.received).toEqual([5]);

    a.moveTo(5);
    last().drop();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(opened).toHaveLength(4);
    expect(query(last())).toEqual([`${ROOM_A}:5`]);
  } finally {
    unfollow();
    await vi.advanceTimersByTimeAsync(0);
  }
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

// fails if: the status keeps saying offline or connecting once no Room is followed, so the band would stay (#122)
it("when the last Room stops being followed, the status says idle, even in the middle of reconnecting", async () => {
  const realtime = createRealtime({ open });
  const statuses: RealtimeStatus[] = [];
  realtime.onStatus((status) => statuses.push(status));
  const stop = realtime.follow(ROOM_A, follower(0).handlers);
  await vi.advanceTimersByTimeAsync(0);
  last().drop();

  stop();
  await vi.advanceTimersByTimeAsync(60_000);

  expect(statuses).toEqual(["connecting", "offline", "idle"]);
  expect(opened).toHaveLength(1);
});

// fails if: Try now waits for the next attempt, keeps the grown wait, or reopens a connection that is open
it("retryNow opens a connection at once and starts the waits over, and does nothing while open or idle", async () => {
  const realtime = createRealtime({ open });
  expect(realtime.retryNow()).toBe(false);
  realtime.follow(ROOM_A, follower(0).handlers);
  await vi.advanceTimersByTimeAsync(0);
  last().drop();
  await vi.advanceTimersByTimeAsync(1_000);
  last().drop();
  await vi.advanceTimersByTimeAsync(2_000);
  last().drop();
  expect(opened).toHaveLength(3);

  expect(realtime.retryNow()).toBe(true);
  expect(opened).toHaveLength(4);
  last().drop();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(opened).toHaveLength(5);

  last().emit("ready", { rooms: [] });
  expect(realtime.retryNow()).toBe(false);
  expect(opened).toHaveLength(5);
});

// fails if: back online, a connection still taken as open is kept, though it may have died without an error (#122)
it("reconnectNow opens a new connection even while one is open, and does nothing with no Room followed", async () => {
  const realtime = createRealtime({ open });
  const statuses: RealtimeStatus[] = [];
  realtime.onStatus((status) => statuses.push(status));
  expect(realtime.reconnectNow()).toBe(false);
  realtime.follow(ROOM_A, follower(0).handlers);
  await vi.advanceTimersByTimeAsync(0);
  last().emit("ready", { rooms: [] });

  expect(realtime.reconnectNow()).toBe(true);

  expect(opened).toHaveLength(2);
  expect(opened[0]?.closed).toBe(true);
  expect(statuses).toEqual(["connecting", "open", "connecting"]);
});

const streamOf = (source: FakeEventSource) => new URL(source.url, "http://web.test").searchParams.get("stream");

/**
 * Signals sent to the API, as `createRealtime` hands them over. Every heartbeat gets `answer.next`, which the test may
 * change.
 */
function recordedSignals() {
  const beats: Array<{ streamId: string; rooms: string[] }> = [];
  const typing: Array<{ roomId: string; typing: boolean }> = [];
  const answer: { next: "kept" | "stream_gone" } = { next: "kept" };
  return {
    beats,
    typing,
    answer,
    signals: {
      heartbeat: async (streamId: string, rooms: string[]) => {
        beats.push({ streamId, rooms });
        return answer.next;
      },
      typing: (roomId: string, isTyping: boolean) => typing.push({ roomId, typing: isTyping }),
    },
  };
}

// fails if: presence is not kept alive by a heartbeat every 20 seconds, beats outlive the connection, or two
// connections share an id (the old one's clean close would take the new one offline)
it("each connection has its own stream id and beats every 20 seconds with its Rooms while open, and not after", async () => {
  const sent = recordedSignals();
  const realtime = createRealtime({ open, signals: sent.signals });
  const stop = realtime.follow(ROOM_A, follower(0).handlers);
  await vi.advanceTimersByTimeAsync(0);
  const first = streamOf(last());
  expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  last().emit("ready", { rooms: [] });

  await vi.advanceTimersByTimeAsync(19_999);
  expect(sent.beats).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(sent.beats).toEqual([
    { streamId: first, rooms: [ROOM_A] },
    { streamId: first, rooms: [ROOM_A] },
  ]);

  last().drop();
  await vi.advanceTimersByTimeAsync(1_000);
  const second = streamOf(last());
  expect(second).not.toBe(first);
  last().emit("ready", { rooms: [] });
  await vi.advanceTimersByTimeAsync(20_000);
  expect(sent.beats.at(-1)).toEqual({ streamId: second, rooms: [ROOM_A] });

  stop();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(sent.beats).toHaveLength(3);
});

// fails if: a connection the server no longer holds (closed, or its presence expired or was lost) goes on beating in
// vain, so the person never shows as present again (ADR-0025)
it("when the server answers a heartbeat that it no longer holds the stream, the tab opens a new connection at once", async () => {
  const sent = recordedSignals();
  const realtime = createRealtime({ open, signals: sent.signals });
  const a = follower(4);
  realtime.follow(ROOM_A, a.handlers);
  await vi.advanceTimersByTimeAsync(0);
  const first = streamOf(last());
  last().emit("ready", { rooms: [] });
  a.moveTo(9);

  sent.answer.next = "stream_gone";
  await vi.advanceTimersByTimeAsync(20_000);

  expect(opened).toHaveLength(2);
  expect(opened[0]?.closed).toBe(true);
  expect(streamOf(last())).not.toBe(first);
  expect(query(last())).toEqual([`${ROOM_A}:9`]);
  sent.answer.next = "kept";
  last().emit("ready", { rooms: [] });
  await vi.advanceTimersByTimeAsync(20_000);
  expect(sent.beats).toEqual([
    { streamId: first, rooms: [ROOM_A] },
    { streamId: streamOf(last()), rooms: [ROOM_A] },
  ]);
});

// fails if: the late answer to a heartbeat of a connection already replaced closes the new one (the review of #137)
it("a late stream_gone for a connection already replaced leaves the new connection open", async () => {
  const late = Promise.withResolvers<"kept" | "stream_gone">();
  const beats: string[] = [];
  const realtime = createRealtime({
    open,
    signals: {
      heartbeat: (streamId) => {
        beats.push(streamId);
        return late.promise;
      },
      typing: () => undefined,
    },
  });
  realtime.follow(ROOM_A, follower(0).handlers);
  await vi.advanceTimersByTimeAsync(0);
  const first = streamOf(last());
  last().emit("ready", { rooms: [] });
  await vi.advanceTimersByTimeAsync(20_000);
  expect(beats).toEqual([first]);

  realtime.follow(ROOM_B, follower(0).handlers);
  await vi.advanceTimersByTimeAsync(0);
  expect(opened).toHaveLength(2);
  late.resolve("stream_gone");
  await vi.advanceTimersByTimeAsync(0);

  expect(opened).toHaveLength(2);
  expect(last().closed).toBe(false);
  expect(query(last())).toEqual([`${ROOM_A}:0`, `${ROOM_B}:0`]);
});

// fails if: who is typing goes to the wrong Room, or a new connection keeps showing someone who stopped meanwhile
it("who is typing goes to the follower of its Room, and a new connection starts from nobody typing", async () => {
  const realtime = createRealtime({ open, signals: recordedSignals().signals });
  const seen: Record<string, string[][]> = { [ROOM_A]: [], [ROOM_B]: [] };
  for (const room of [ROOM_A, ROOM_B]) {
    realtime.follow(room, {
      ...follower(0).handlers,
      typing: (authors) => seen[room]?.push(authors.map((author) => author.id)),
    });
  }
  await vi.advanceTimersByTimeAsync(0);
  last().emit("ready", { rooms: [] });
  const bea = { type: "user", id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6" };

  last().emit("room.typing", { roomId: ROOM_B, typing: [bea] });
  last().drop();
  await vi.advanceTimersByTimeAsync(1_000);
  last().emit("ready", { rooms: [] });

  // Cleared once, when the connection dropped; the new one starts from nobody and the server sends only changes.
  expect(seen).toEqual({ [ROOM_A]: [[]], [ROOM_B]: [[bea.id], []] });
});

// fails if: someone stays shown as typing while the connection is down and no new one is ready
it("when the connection drops, nobody is shown typing, even if no new connection gets ready", async () => {
  const realtime = createRealtime({ open, signals: recordedSignals().signals });
  const seen: string[][] = [];
  realtime.follow(ROOM_A, { ...follower(0).handlers, typing: (authors) => seen.push(authors.map((a) => a.id)) });
  await vi.advanceTimersByTimeAsync(0);
  last().emit("ready", { rooms: [] });
  const bea = { type: "user", id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6" };
  last().emit("room.typing", { roomId: ROOM_A, typing: [bea] });

  last().drop();
  await vi.advanceTimersByTimeAsync(60_000);

  expect(opened.length).toBeGreaterThan(1);
  expect(seen.at(-1)).toEqual([]);
});

// fails if: who is present goes to the wrong Room, or stays shown after the connection drops
it("who is present goes to the follower of its Room, and nobody is shown present once the connection drops", async () => {
  const realtime = createRealtime({ open, signals: recordedSignals().signals });
  const seen: Record<string, string[][]> = { [ROOM_A]: [], [ROOM_B]: [] };
  for (const room of [ROOM_A, ROOM_B]) {
    realtime.follow(room, { ...follower(0).handlers, presence: (people) => seen[room]?.push(people) });
  }
  await vi.advanceTimersByTimeAsync(0);
  last().emit("ready", { rooms: [] });
  const bea = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6";

  last().emit("room.presence", { roomId: ROOM_B, present: [bea] });
  last().drop();

  expect(seen).toEqual({ [ROOM_A]: [[]], [ROOM_B]: [[bea], []] });
});

// fails if: the typing signal of the composer does not reach the API
it("a typing signal of a Room goes to the API", () => {
  const sent = recordedSignals();
  const realtime = createRealtime({ open, signals: sent.signals });

  realtime.typing(ROOM_A, true);
  realtime.typing(ROOM_A, false);

  expect(sent.typing).toEqual([
    { roomId: ROOM_A, typing: true },
    { roomId: ROOM_A, typing: false },
  ]);
});

// fails if: expired typing survives promotion, replacement state is merged, or delayed old frames overwrite ready
it("promotion replaces live state with the ready snapshot despite delayed old frames", async () => {
  const realtime = createRealtime({ open });
  const author = event(1).author;
  const other = { type: "user", id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b5" };
  const typing: unknown[] = [];
  const presence: unknown[] = [];
  const stop = realtime.follow(ROOM_A, {
    ...follower(0).handlers,
    typing: (authors) => typing.push(authors),
    presence: (people) => presence.push(people),
  });
  await vi.advanceTimersByTimeAsync(0);
  const old = last();
  old.emit("ready", { rooms: [], live: [{ roomId: ROOM_A, present: [author.id], typing: [author] }] });
  expect(typing).toEqual([[author]]);
  expect(presence).toEqual([[author.id]]);
  old.emit("room.typing", { roomId: ROOM_A, typing: [author] });
  old.emit("room.presence", { roomId: ROOM_A, present: [author.id] });
  old.emit("reconnect", { reason: "lifetime" });
  const replacement = last();
  // Typing expired on the server while both streams were open; the old frames arrive late.
  old.emit("room.typing", { roomId: ROOM_A, typing: [other] });
  old.emit("room.presence", { roomId: ROOM_A, present: [other.id] });
  replacement.emit("ready", { rooms: [], live: [{ roomId: ROOM_A, present: [], typing: [] }] });
  old.emit("room.typing", { roomId: ROOM_A, typing: [author] });
  old.emit("room.presence", { roomId: ROOM_A, present: [author.id] });
  expect(typing.at(-1)).toEqual([]);
  expect(presence.at(-1)).toEqual([]);
  // The replacement alone owns subsequent ephemeral changes.
  replacement.emit("room.typing", { roomId: ROOM_A, typing: [other] });
  replacement.emit("room.presence", { roomId: ROOM_A, present: [other.id] });
  expect(typing.at(-1)).toEqual([other]);
  expect(presence.at(-1)).toEqual([other.id]);
  stop();
  await vi.advanceTimersByTimeAsync(0);
});

// fails if: lifetime rotation waits, clears live state, closes the old stream before ready, or repeats overlap events
it("a planned close opens immediately and keeps live state until the replacement is ready", async () => {
  const statuses: RealtimeStatus[] = [];
  const typing: unknown[] = [];
  const presence: unknown[] = [];
  const a = follower(4);
  const realtime = createRealtime({ open, signals: recordedSignals().signals });
  realtime.onStatus((status) => statuses.push(status));
  const stop = realtime.follow(ROOM_A, {
    ...a.handlers,
    typing: (v) => typing.push(v),
    presence: (v) => presence.push(v),
  });
  await vi.advanceTimersByTimeAsync(0);
  const old = last();
  old.emit("ready", { rooms: [] });
  old.emit("room.presence", { roomId: ROOM_A, present: [event(1).author.id] });
  old.emit("room.typing", { roomId: ROOM_A, typing: [event(1).author] });
  old.emit("reconnect", { reason: "lifetime" });
  expect(opened).toHaveLength(2);
  const replacement = last();
  expect(query(replacement)).toEqual([`${ROOM_A}:4`]);
  old.emit("ready", { rooms: [] });
  expect(old.closed).toBe(false);
  replacement.emit("reconnect", { reason: "lifetime" });
  expect(opened).toHaveLength(2);
  old.emit("room.event", { roomId: ROOM_A, event: event(5) });
  replacement.emit("ready", { rooms: [] });
  replacement.emit("room.event", { roomId: ROOM_A, event: event(5) });
  replacement.emit("room.event", { roomId: ROOM_A, event: event(6) });
  old.drop();
  old.emit("ready", { rooms: [] });
  old.emit("room.presence", { roomId: ROOM_A, present: [] });
  expect(old.closed).toBe(true);
  expect(replacement.closed).toBe(false);
  expect(a.received).toEqual([5, 6]);
  expect(statuses).toEqual(["connecting", "open"]);
  expect(presence).toEqual([[event(1).author.id]]);
  expect(typing).toEqual([[event(1).author]]);
  stop();
  await vi.advanceTimersByTimeAsync(0);
});

// fails if: a failed replacement loops immediately, keeps either connection, or leaves stale live state
it("a failed replacement falls back to the existing one-second retry", async () => {
  const statuses: RealtimeStatus[] = [];
  const presence: unknown[] = [];
  const realtime = createRealtime({ open });
  realtime.onStatus((status) => statuses.push(status));
  const stop = realtime.follow(ROOM_A, { ...follower(0).handlers, presence: (v) => presence.push(v) });
  await vi.advanceTimersByTimeAsync(0);
  const old = last();
  old.emit("ready", { rooms: [] });
  old.emit("reconnect", { reason: "lifetime" });
  last().drop();
  expect(old.closed).toBe(true);
  expect(last().closed).toBe(true);
  expect(statuses).toEqual(["connecting", "open", "offline"]);
  expect(presence).toEqual([[]]);
  await vi.advanceTimersByTimeAsync(999);
  expect(opened).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(opened).toHaveLength(3);
  stop();
  await vi.advanceTimersByTimeAsync(0);
});

// fails if: a repeated/invalid warning opens extra streams, the old EOF marks offline, or unsubscribe leaks a stream
it("rotation ignores duplicate warnings and the old EOF, and unsubscribing cancels both streams", async () => {
  const realtime = createRealtime({ open });
  const statuses: RealtimeStatus[] = [];
  realtime.onStatus((status) => statuses.push(status));
  const stop = realtime.follow(ROOM_A, follower(0).handlers);
  await vi.advanceTimersByTimeAsync(0);
  const old = last();
  old.emit("ready", { rooms: [] });
  old.emit("reconnect", { reason: "unexpected" });
  expect(opened).toHaveLength(1);
  old.emit("reconnect", { reason: "lifetime" });
  old.emit("reconnect", { reason: "lifetime" });
  expect(opened).toHaveLength(2);
  old.drop();
  expect(old.closed).toBe(true);
  last().emit("ready", { rooms: [] });
  expect(statuses).toEqual(["connecting", "open"]);
  last().emit("reconnect", { reason: "lifetime" });
  expect(opened).toHaveLength(3);
  stop();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(opened.every((s) => s.closed)).toBe(true);
  expect(statuses.at(-1)).toBe("idle");
  expect(opened).toHaveLength(3);
});

// fails if: rotation leaves the old heartbeat running alongside the new one
it("the replacement takes over the heartbeat with a distinct stream id", async () => {
  const sent = recordedSignals();
  const realtime = createRealtime({ open, signals: sent.signals });
  const stop = realtime.follow(ROOM_A, follower(0).handlers);
  await vi.advanceTimersByTimeAsync(0);
  const old = last();
  const first = streamOf(old);
  old.emit("ready", { rooms: [] });
  await vi.advanceTimersByTimeAsync(19_999);
  old.emit("reconnect", { reason: "lifetime" });
  const second = streamOf(last());
  expect(second).not.toBe(first);
  last().emit("ready", { rooms: [] });
  await vi.advanceTimersByTimeAsync(20_000);
  expect(sent.beats).toEqual([{ streamId: second, rooms: [ROOM_A] }]);
  stop();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(sent.beats).toHaveLength(1);
});

// fails if: a follower without a history cursor skips writes made between the two subscriptions
it("rotation carries the initial ready position even when the follower had no history cursor", async () => {
  const realtime = createRealtime({ open });
  const a = follower(undefined);
  const stop = realtime.follow(ROOM_A, a.handlers);
  await vi.advanceTimersByTimeAsync(0);
  last().emit("ready", { rooms: [{ roomId: ROOM_A, lastSeq: 7 }] });
  last().emit("reconnect", { reason: "lifetime" });
  expect(query(last())).toEqual([`${ROOM_A}:7`]);
  last().emit("ready", { rooms: [{ roomId: ROOM_A, lastSeq: 8 }] });
  last().emit("room.event", { roomId: ROOM_A, event: event(8) });
  expect(a.received).toEqual([8]);
  stop();
  await vi.advanceTimersByTimeAsync(0);
});
