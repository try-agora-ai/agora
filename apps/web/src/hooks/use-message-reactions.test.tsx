import type { RoomEvent } from "@agora/contracts";
import { act, renderHook, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { useMessageReactions } from "./use-message-reactions.ts";

const userId = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6";
const message: RoomEvent = {
  seq: 1,
  eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000001",
  type: "message.posted",
  author: { type: "user", id: userId },
  payload: { text: "Ready" },
  createdAt: "2026-10-02T10:00:00.000Z",
};
const changed: RoomEvent = {
  seq: 11,
  eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000011",
  type: "reaction.changed",
  author: { type: "user", id: userId },
  payload: { messageSeq: 1, emoji: "✅" },
  createdAt: "2026-10-02T10:00:00.000Z",
};

// fails if: a delayed snapshot replaces a newer reaction delivered by the live log
it("a live reaction wins over a delayed older snapshot, including under StrictMode", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const api = fakeApiFetch({ "/api/rooms/room_a/reactions?seqs=1": held.promise });
  const client = createApiClient({ fetch: api.fetch });
  const { result, rerender } = renderHook(
    ({ events }) => useMessageReactions(client, "room_a", events, () => undefined),
    { initialProps: { events: Array<RoomEvent>(message) }, wrapper: StrictMode },
  );
  rerender({ events: [message, changed] });
  await act(async () => {
    held.resolve({ status: 200, body: { lastSeq: 10, reactions: [{ messageSeq: 1, userId, emoji: "👍" }] } });
  });
  await waitFor(() => expect(result.current.current.get(1)).toEqual([{ messageSeq: 1, userId, emoji: "✅" }]));
  expect(api.signals.map((signal) => signal.aborted)).toEqual([true, false]);
});

// fails if: switching conversations shows another conversation's reactions while its own snapshot is pending
it("switching conversations clears previous reactions even when both messages have the same seq", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const api = fakeApiFetch({
    "/api/rooms/room_a/reactions?seqs=1": {
      status: 200,
      body: { lastSeq: 10, reactions: [{ messageSeq: 1, userId, emoji: "👍" }] },
    },
    "/api/rooms/room_b/reactions?seqs=1": held.promise,
  });
  const client = createApiClient({ fetch: api.fetch });
  const { result, rerender } = renderHook(
    ({ roomId }) => useMessageReactions(client, roomId, [message], () => undefined),
    { initialProps: { roomId: "room_a" } },
  );
  await waitFor(() => expect(result.current.current.get(1)).toEqual([{ messageSeq: 1, userId, emoji: "👍" }]));
  rerender({ roomId: "room_b" });
  expect(result.current.current.get(1)).toEqual([]);
  await act(async () => {
    held.resolve({ status: 200, body: { lastSeq: 1, reactions: [] } });
  });
  await waitFor(() => expect(api.requests).toHaveLength(2));
});
