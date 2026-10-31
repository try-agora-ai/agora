import { renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import type { RoomChangeResult } from "@/lib/api.ts";
import { useRoomChange } from "./use-room-change.ts";

// #441: a change to a Room keeps its eventId until it gets a definite answer, and says what to tell the person.

const EVENT = {
  seq: 1,
  eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000001",
  type: "room.archived",
  author: { type: "user", id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4" },
  payload: {},
  createdAt: "2026-10-02T10:00:00.000Z",
} as const;

/** The hook, with the eventIds each attempt was sent with and how many times the person was signed out. */
function sender() {
  const sent: string[] = [];
  let signedOut = 0;
  const { result } = renderHook(() =>
    useRoomChange(
      (failure) => `Failed: ${failure}`,
      () => signedOut++,
    ),
  );
  const send = (key: string, answer: RoomChangeResult) =>
    result.current(key, async (eventId) => {
      sent.push(eventId);
      return answer;
    });
  return { send, sent, signedOut: () => signedOut };
}

// fails if: a stored change answers anything but its event, or its eventId is used again by the next change
it("a stored change answers its event, and the next change of the same kind gets a new eventId", async () => {
  const { send, sent } = sender();

  expect(await send("archive", { ok: true, value: EVENT })).toEqual({ ok: true, event: EVENT });
  await send("archive", { ok: true, value: EVENT });

  expect(new Set(sent).size).toBe(2);
});

// fails if: an answer that may not have reached the API spends the eventId, or a definite one keeps it
it.each([
  ["unreachable", true],
  ["unexpected", true],
  ["unavailable", true],
  ["library_unavailable", false],
  ["not_found", false],
] as const)("after %s, trying again keeps the eventId: %s", async (failure, kept) => {
  const { send, sent } = sender();

  await send("archive", { ok: false, failure });
  await send("archive", { ok: true, value: EVENT });

  expect(sent[0] === sent[1]).toBe(kept);
});

// fails if: a refusal keeps the eventId, which would bring the refusal back instead of trying again
it("a refusal spends the eventId and answers the API's message", async () => {
  const { send, sent } = sender();

  const answer = await send("archive", { ok: false, failure: "refused", message: "Not here.", code: "forbidden" });
  await send("archive", { ok: true, value: EVENT });

  expect(answer).toEqual({ ok: false, message: "Not here." });
  expect(sent[0]).not.toBe(sent[1]);
});

// fails if: a change of another kind reuses the eventId kept for the first one
it("a change of another kind does not take the eventId kept for the first", async () => {
  const { send, sent } = sender();

  await send("archive", { ok: false, failure: "unreachable" });
  await send("restore", { ok: true, value: EVENT });

  expect(sent[0]).not.toBe(sent[1]);
});

// fails if: a failure tells the person the wrong thing
it.each([
  ["not_found", "Room not found."],
  ["unreachable", "Failed: unreachable"],
  ["unavailable", "Failed: unavailable"],
] as const)("after %s it says %s", async (failure, message) => {
  const { send } = sender();

  expect(await send("archive", { ok: false, failure })).toEqual({ ok: false, message });
});

// fails if: an ended session is not handed to the screen, or is shown as an error to the person
it("an ended session signs the person out and tells them nothing", async () => {
  const { send, signedOut } = sender();

  expect(await send("archive", { ok: false, failure: "unauthenticated" })).toEqual({ ok: false, message: null });
  expect(signedOut()).toBe(1);
});
