import type { RoomEvent } from "@agora/contracts";
import { expect, it } from "vitest";
import { mergeRoomEvents } from "./merge-room-events.ts";

const event = (seq: number): RoomEvent => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
  type: "message.posted",
  author: { type: "user", id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4" },
  payload: { text: `message ${seq}` },
  createdAt: "2026-10-02T10:00:00.000Z",
});

// fails if: appending newer ordered events scans or sorts the previously loaded history
it("newer ordered events append without inspecting the older seqs", () => {
  let inspected = 0;
  const first = {
    ...event(1),
    get seq() {
      inspected++;
      return 1;
    },
  };
  const current = [first, event(2)];
  const incoming = [event(3), event(4)];

  const merged = mergeRoomEvents(current, incoming);

  expect(inspected).toBe(0);
  expect(merged).toEqual([first, current[1], incoming[0], incoming[1]]);
  expect(current).toHaveLength(2);
});

// fails if: the append path accepts an unordered batch, or the fallback loses known events
it("out-of-order incoming events merge into seq order", () => {
  expect(mergeRoomEvents([event(2), event(4)], [event(6), event(5), event(1), event(3)]).map((e) => e.seq)).toEqual([
    1, 2, 3, 4, 5, 6,
  ]);
});

// fails if: a repeated seq inside a newer batch or across the history is appended twice
it("duplicates in a batch and in the history appear once", () => {
  expect(mergeRoomEvents([event(1), event(2)], [event(3), event(3), event(2)]).map((e) => e.seq)).toEqual([1, 2, 3]);
});

// fails if: the fast path compares only the incoming seqs and ignores the end of the history
it("an ordered batch overlapping the history does not duplicate its last event", () => {
  expect(mergeRoomEvents([event(1), event(2)], [event(2), event(3)]).map((e) => e.seq)).toEqual([1, 2, 3]);
});

// fails if: equal seqs are treated as ascending by the append path
it("a newer batch containing a duplicate does not append that duplicate", () => {
  expect(mergeRoomEvents([event(1), event(2)], [event(3), event(3)]).map((e) => e.seq)).toEqual([1, 2, 3]);
});
