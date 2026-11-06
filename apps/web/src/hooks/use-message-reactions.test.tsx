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

// fails if: a successful HTTP confirmation waits for SSE before showing the choice or withdrawal
it("HTTP confirmation shows a choice and its withdrawal before either SSE event arrives", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const removed: RoomEvent = {
    ...changed,
    seq: 12,
    eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000012",
    payload: { messageSeq: 1, emoji: null },
  };
  const api = fakeApiFetch({
    "/api/rooms/room_a/reactions?seqs=1": { status: 200, body: { lastSeq: 1, reactions: [] } },
    "POST /api/rooms/room_a/reactions": [held.promise, { status: 201, body: removed }],
  });
  const client = createApiClient({ fetch: api.fetch });
  const { result, rerender } = renderHook(
    ({ events }) => useMessageReactions(client, "room_a", events, () => undefined),
    { initialProps: { events: Array<RoomEvent>(message) } },
  );
  await waitFor(() => expect(api.requests).toHaveLength(1));
  let saved: Promise<void> | undefined;
  act(() => {
    saved = result.current.change(1, "✅", changed.eventId);
  });
  expect(result.current.current.get(1)).toEqual([]);
  await act(async () => {
    held.resolve({ status: 201, body: changed });
    await saved;
  });
  expect(result.current.current.get(1)).toEqual([{ messageSeq: 1, userId, emoji: "✅" }]);
  await act(async () => {
    await result.current.change(1, null, removed.eventId);
  });
  expect(result.current.current.get(1)).toEqual([]);
  rerender({ events: [message, changed, removed] });
  expect(result.current.current.get(1)).toEqual([]);
  expect(api.bodies).toEqual([
    { eventId: changed.eventId, messageSeq: 1, emoji: "✅" },
    { eventId: removed.eventId, messageSeq: 1, emoji: null },
  ]);
});

// fails if: a network error, server refusal or expired session silently replaces the current reaction
it.each([
  { name: "network failure", response: new TypeError("offline"), signedOut: 0 },
  {
    name: "server failure",
    response: { status: 503, body: { type: "about:blank", title: "Unavailable", status: 503, code: "unavailable" } },
    signedOut: 0,
  },
  {
    name: "expired session",
    response: { status: 401, body: { type: "about:blank", title: "Unauthorized", status: 401, code: "unauthorized" } },
    signedOut: 1,
  },
])("a $name rejects the write and preserves the previous choice", async ({ response, signedOut }) => {
  const api = fakeApiFetch({
    "/api/rooms/room_a/reactions?seqs=1": {
      status: 200,
      body: { lastSeq: 10, reactions: [{ messageSeq: 1, userId, emoji: "👍" }] },
    },
    "POST /api/rooms/room_a/reactions": response,
  });
  const client = createApiClient({ fetch: api.fetch });
  let signedOutCount = 0;
  const { result } = renderHook(() =>
    useMessageReactions(client, "room_a", [message], () => {
      signedOutCount++;
    }),
  );
  await waitFor(() => expect(result.current.current.get(1)).toEqual([{ messageSeq: 1, userId, emoji: "👍" }]));
  await act(async () => {
    await expect(result.current.change(1, "✅", changed.eventId)).rejects.toThrow("Could not save reaction");
  });
  expect(result.current.current.get(1)).toEqual([{ messageSeq: 1, userId, emoji: "👍" }]);
  expect(signedOutCount).toBe(signedOut);
});

// fails if: a write confirmed after a conversation switch puts the old reaction into the new conversation
it("a delayed write confirmation from the previous conversation is discarded", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const api = fakeApiFetch({
    "/api/rooms/room_a/reactions?seqs=1": { status: 200, body: { lastSeq: 1, reactions: [] } },
    "/api/rooms/room_b/reactions?seqs=1": { status: 200, body: { lastSeq: 1, reactions: [] } },
    "POST /api/rooms/room_a/reactions": held.promise,
  });
  const client = createApiClient({ fetch: api.fetch });
  const { result, rerender } = renderHook(
    ({ roomId }) => useMessageReactions(client, roomId, [message], () => undefined),
    { initialProps: { roomId: "room_a" } },
  );
  let saved: Promise<void> | undefined;
  act(() => {
    saved = result.current.change(1, "✅", changed.eventId);
  });
  rerender({ roomId: "room_b" });
  await waitFor(() => expect(api.requests).toContain("GET /api/rooms/room_b/reactions?seqs=1"));
  await act(async () => {
    held.resolve({ status: 201, body: changed });
    await saved;
  });
  expect(result.current.current.get(1)).toEqual([]);
  expect(api.bodies).toEqual([{ eventId: changed.eventId, messageSeq: 1, emoji: "✅" }]);
});
