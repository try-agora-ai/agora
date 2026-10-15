import type { RoomEvent } from "@agora/contracts";
import { expect, it } from "vitest";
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
