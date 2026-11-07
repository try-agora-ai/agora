import type { RoomEvent } from "@agora/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { ownTimers } from "@/testing/own-timers.ts";
import { createRoomSync } from "./room-sync.ts";

const event = (seq: number): RoomEvent => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
  type: "message.posted",
  author: { type: "user", id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4" },
  payload: { text: `message ${seq}` },
  createdAt: "2026-10-02T10:00:00.000Z",
});
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => event(from + i));

/** The log as the server has it, read after a seq a page at a time, and every read recorded. */
function server(lastSeq: number, pageSize = 50) {
  const reads: number[] = [];
  return {
    reads,
    async fetchAfter(after: number): Promise<RoomEvent[] | null> {
      reads.push(after);
      return range(after + 1, Math.min(after + pageSize, lastSeq));
    },
  };
}

function sync(fetchAfter: (after: number) => Promise<RoomEvent[] | null>) {
  const applied: number[] = [];
  const s = createRoomSync({ fetchAfter, apply: (events) => applied.push(...events.map((e) => e.seq)) });
  return { s, applied };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

// fails if: an ordinary live event allocates batch timers despite having no replay to collect
it("a live event is applied without creating a batch timer", async () => {
  vi.useFakeTimers();
  const timer = vi.spyOn(globalThis, "setTimeout");
  const { s, applied } = sync(server(2).fetchAfter);
  s.start(1);
  await s.receive([event(2)]);
  expect(applied).toEqual([2]);
  expect(timer).not.toHaveBeenCalled();
});

// fails if: a short gap between SSE chunks renders a partial replay before the advertised end
it("a known replay waits across separate SSE chunks until its last seq arrives", async () => {
  vi.useFakeTimers();
  const { s, applied } = sync(server(3).fetchAfter);
  s.start(1);
  s.replay(3);
  const first = s.receive([event(2)]);
  await vi.advanceTimersByTimeAsync(10);
  expect(applied).toEqual([]);
  await s.receive([event(3)]);
  await first;
  expect(applied).toEqual([2, 3]);
});

// fails if: an incomplete known replay can wait forever for its advertised last seq
it("an incomplete known replay flushes at the 50 ms deadline", async () => {
  vi.useFakeTimers();
  const batches: number[][] = [];
  const s = createRoomSync({
    fetchAfter: server(3).fetchAfter,
    apply: (events) => batches.push(events.map((e) => e.seq)),
  });
  s.start(1);
  s.replay(3);
  const received = s.receive([event(2)]);
  await vi.advanceTimersByTimeAsync(49);
  expect(batches).toEqual([]);
  await vi.advanceTimersByTimeAsync(2);
  expect(batches).toEqual([[2]]);
  await received;
  s.close();
});

// fails if: the last advertised replay seq still waits for the quiet timer, or live events keep waiting afterward
it("the advertised end flushes the replay at once and live events resume without a timer", async () => {
  vi.useFakeTimers();
  const batches: number[][] = [];
  const s = createRoomSync({
    fetchAfter: server(4).fetchAfter,
    apply: (events) => batches.push(events.map((e) => e.seq)),
  });
  const timers = ownTimers();
  s.start(1);
  s.replay(3);
  const first = timers.run(() => s.receive([event(2)]));
  await vi.advanceTimersByTimeAsync(0);
  expect(batches).toEqual([]);
  await timers.run(() => s.receive([event(3)]));
  await first;
  expect(batches).toEqual([[2, 3]]);
  expect(timers.pending()).toBe(0);
  await timers.run(() => s.receive([event(4)]));
  expect(batches).toEqual([[2, 3], [4]]);
  // The replay's deadline, and nothing for the live event.
  expect(timers.scheduled()).toEqual([50]);
  expect(timers.pending()).toBe(0);
});

// fails if: the quiet timer keeps moving forever while messages arrive continuously
it("a continuous stream is applied within 50 ms without waiting for silence", async () => {
  vi.useFakeTimers();
  const batches: number[][] = [];
  const s = createRoomSync({
    fetchAfter: server(20).fetchAfter,
    apply: (events) => batches.push(events.map((e) => e.seq)),
  });
  s.start(0);
  s.replay();
  for (const item of range(1, 13)) {
    void s.receive([item]);
    await vi.advanceTimersByTimeAsync(4);
  }

  expect(batches).toEqual([[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]]);
  for (const item of range(14, 26)) {
    void s.receive([item]);
    await vi.advanceTimersByTimeAsync(4);
  }
  expect(batches).toEqual([
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13],
    [14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26],
  ]);
  await vi.runAllTimersAsync();
});

// fails if: separate SSE deliveries in one frame apply the growing log once per event
it("100 events delivered in one frame are applied as one batch", async () => {
  vi.useFakeTimers();
  const api = server(100);
  const batches: RoomEvent[][] = [];
  const s = createRoomSync({ fetchAfter: api.fetchAfter, apply: (events) => batches.push(events) });
  s.start(0);
  s.replay();
  const received: Promise<void>[] = [];
  for (const item of range(1, 100)) {
    received.push(s.receive([item]));
    // EventSource callbacks are separate tasks, with a microtask checkpoint between them.
    await vi.advanceTimersByTimeAsync(item.seq % 10 === 0 ? 1 : 0);
  }
  await vi.runAllTimersAsync();
  await Promise.all(received);

  expect(batches).toHaveLength(1);
  expect(batches[0]?.map((item) => item.seq)).toEqual(range(1, 100).map((item) => item.seq));
  expect(s.position()).toBe(100);
  expect(api.reads).toEqual([]);
});

// fails if: an event delivered twice, or one already loaded with the history, is applied again
it("an event already applied is discarded, and nothing is read from the server", async () => {
  const api = server(3);
  const { s, applied } = sync(api.fetchAfter);
  s.start(2);

  await s.receive([event(3)]);
  await s.receive([event(3)]);
  await s.receive([event(1), event(2)]);

  expect(applied).toEqual([3]);
  expect(s.position()).toBe(3);
  expect(api.reads).toEqual([]);
});

// fails if: a seq beyond the next one is applied before the missing range is fetched
it("a seq beyond the next one asks for the range that is missing and applies everything in order", async () => {
  const api = server(6);
  const { s, applied } = sync(api.fetchAfter);
  s.start(2);

  await s.receive([event(6)]);

  expect(api.reads).toEqual([2]);
  expect(applied).toEqual([3, 4, 5, 6]);
  expect(s.position()).toBe(6);
});

// fails if: a hole bigger than one page is filled only with its first page
it("a hole bigger than a page is read page by page up to the event that revealed it", async () => {
  const api = server(9, 3);
  const { s, applied } = sync(api.fetchAfter);
  s.start(0);

  await s.receive([event(9)]);

  expect(api.reads).toEqual([0, 3, 6]);
  expect(applied).toEqual(range(1, 9).map((e) => e.seq));
});

// fails if: events arriving while the hole is being read are applied before it, or twice
it("events that arrive while the hole is read wait for it, then come once each", async () => {
  const held = Promise.withResolvers<RoomEvent[] | null>();
  const { s, applied } = sync(() => held.promise);
  s.start(2);

  const first = s.receive([event(5)]);
  const second = s.receive([event(6), event(5)]);
  held.resolve(range(3, 5));
  await Promise.all([first, second]);

  expect(applied).toEqual([3, 4, 5, 6]);
});

// fails if: a failed read of the hole loses the event that revealed it, or applies it over the hole
it("when reading the hole fails, nothing is applied over it, and the next event tries again", async () => {
  const answers: Array<RoomEvent[] | null> = [null, range(3, 5)];
  const { s, applied } = sync(async () => answers.shift() ?? []);
  s.start(2);

  await s.receive([event(5)]);
  expect(applied).toEqual([]);
  await s.receive([event(6)]);

  expect(applied).toEqual([3, 4, 5, 6]);
});

// fails if: closing leaves the batch's callers waiting, or a late callback starts another timer
it("closing settles the queued batch and ignores later deliveries", async () => {
  vi.useFakeTimers();
  const { s, applied } = sync(server(2).fetchAfter);
  const timers = ownTimers();
  s.start(1);
  s.replay();
  let settled = false;
  void timers
    .run(() => s.receive([event(2)]))
    .then(() => {
      settled = true;
    });

  s.close();
  await Promise.resolve();
  expect(settled).toBe(true);
  const late = timers.run(() => s.receive([event(2)]));
  // The batch's deadline and quiet timer, both cleared by close; the late delivery starts none.
  expect(timers.scheduled()).toEqual([50, 5]);
  expect(timers.pending()).toBe(0);
  await late;
  expect(applied).toEqual([]);
});

// fails if: a gap read that finishes after close applies or reads another page
it("closing during a gap read discards its late answer", async () => {
  vi.useFakeTimers();
  const held = Promise.withResolvers<RoomEvent[] | null>();
  const reads: number[] = [];
  const { s, applied } = sync(async (after) => {
    reads.push(after);
    return held.promise;
  });
  s.start(1);
  const received = s.receive([event(4)]);
  await vi.advanceTimersByTimeAsync(5);
  expect(reads).toEqual([1]);

  s.close();
  held.resolve(range(2, 3));
  await received;

  expect(reads).toEqual([1]);
  expect(applied).toEqual([]);
  expect(s.position()).toBe(1);
});

// fails if: a flush already queued as a microtask can apply its waiting events after close
it("closing discards a batch whose flush has just been scheduled", async () => {
  vi.useFakeTimers();
  const { s, applied } = sync(server(2).fetchAfter);
  s.start(1);
  s.replay();
  const received = s.receive([event(2)]);
  vi.advanceTimersByTime(5);
  s.close();
  await received;

  expect(applied).toEqual([]);
});
