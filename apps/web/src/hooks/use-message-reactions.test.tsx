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
    ({ events }: { events: RoomEvent[] }) => useMessageReactions(client, "room_a", events, () => undefined),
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
    ({ events }: { events: RoomEvent[] }) => useMessageReactions(client, "room_a", events, () => undefined),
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

// fails if: empty/system-only history triggers reads, or a live update reloads messages already requested
it("only new message sequences are read, including messages in older pages", async () => {
  const second: RoomEvent = { ...message, seq: 2, eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000002" };
  const renamed: RoomEvent = {
    ...message,
    type: "room.renamed",
    author: { type: "user", id: userId },
    payload: { name: "Plan" },
  };
  const api = fakeApiFetch({
    "/api/rooms/room_a/reactions?seqs=2": {
      status: 200,
      body: { lastSeq: 10, reactions: [{ messageSeq: 2, userId, emoji: "👀" }] },
    },
    "/api/rooms/room_a/reactions?seqs=1": {
      status: 200,
      body: { lastSeq: 10, reactions: [{ messageSeq: 1, userId, emoji: "👍" }] },
    },
  });
  const client = createApiClient({ fetch: api.fetch });
  const noEvents: RoomEvent[] = [];
  const { result, rerender } = renderHook(
    ({ events }: { events: RoomEvent[] }) => useMessageReactions(client, "room_a", events, () => undefined),
    { initialProps: { events: noEvents } },
  );
  expect([...result.current.current]).toEqual([]);
  expect(result.current.failed).toBe(false);
  expect(api.requests).toEqual([]);
  rerender({ events: [renamed, second] });
  await waitFor(() => expect(result.current.current.get(2)).toEqual([{ messageSeq: 2, userId, emoji: "👀" }]));
  rerender({ events: [message, renamed, second, changed] });
  await waitFor(() => expect(result.current.current.get(1)).toEqual([{ messageSeq: 1, userId, emoji: "✅" }]));
  expect(result.current.current.get(2)).toEqual([{ messageSeq: 2, userId, emoji: "👀" }]);
  expect(api.requests).toEqual(["GET /api/rooms/room_a/reactions?seqs=2", "GET /api/rooms/room_a/reactions?seqs=1"]);
});

// fails if: one batch is dropped, too large, mixed with another message's rows, or requested again on rerender
it("51 messages read two bounded batches and keep each person's reaction on its message", async () => {
  const events: RoomEvent[] = Array.from({ length: 51 }, (_, index) => ({ ...message, seq: index + 1 }));
  const first = Promise.withResolvers<{ status: number; body: unknown }>();
  const last = Promise.withResolvers<{ status: number; body: unknown }>();
  const seqs = Array.from({ length: 50 }, (_, index) => index + 1).join("%2C");
  const api = fakeApiFetch({
    [`/api/rooms/room_a/reactions?seqs=${seqs}`]: first.promise,
    "/api/rooms/room_a/reactions?seqs=51": last.promise,
  });
  const client = createApiClient({ fetch: api.fetch });
  const { result, rerender } = renderHook(
    ({ events }: { events: RoomEvent[] }) => useMessageReactions(client, "room_a", events, () => undefined),
    { initialProps: { events } },
  );
  await act(async () => {
    last.resolve({ status: 200, body: { lastSeq: 100, reactions: [{ messageSeq: 51, userId, emoji: "🙏" }] } });
  });
  await waitFor(() => expect(result.current.current.get(51)).toEqual([{ messageSeq: 51, userId, emoji: "🙏" }]));
  await act(async () => {
    first.resolve({
      status: 200,
      body: {
        lastSeq: 99,
        reactions: [
          { messageSeq: 1, userId, emoji: "👍" },
          { messageSeq: 50, userId, emoji: "👀" },
        ],
      },
    });
  });
  await waitFor(() => expect(result.current.current.get(1)).toEqual([{ messageSeq: 1, userId, emoji: "👍" }]));
  expect(result.current.current.get(2)).toEqual([]);
  expect(result.current.current.get(50)).toEqual([{ messageSeq: 50, userId, emoji: "👀" }]);
  expect(result.current.current.get(51)).toEqual([{ messageSeq: 51, userId, emoji: "🙏" }]);
  rerender({ events: [...events, changed] });
  expect(api.requests).toHaveLength(2);
});

// fails if: a failed reading cannot be retried, remains failed while retrying, or clears the previous visible state
it("a failed snapshot is retried and clears its error while the new reading is pending", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const api = fakeApiFetch({ "/api/rooms/room_a/reactions?seqs=1": [new TypeError("offline"), held.promise] });
  const client = createApiClient({ fetch: api.fetch });
  const { result } = renderHook(() => useMessageReactions(client, "room_a", [message, changed], () => undefined));
  await waitFor(() => expect(result.current.failed).toBe(true));
  expect(result.current.current.get(1)).toEqual([{ messageSeq: 1, userId, emoji: "✅" }]);
  act(() => result.current.retry());
  expect(result.current.failed).toBe(false);
  await waitFor(() => expect(api.requests).toHaveLength(2));
  await act(async () => {
    held.resolve({ status: 200, body: { lastSeq: 12, reactions: [{ messageSeq: 1, userId, emoji: "🙏" }] } });
  });
  await waitFor(() => expect(result.current.current.get(1)).toEqual([{ messageSeq: 1, userId, emoji: "🙏" }]));
  expect(result.current.failed).toBe(false);
});

// fails if: an expired read signs out an obsolete callback or a server failure signs anyone out
it.each([
  { status: 401, signedOut: 1 },
  { status: 503, signedOut: 0 },
])("a read answered $status uses the current signed-out callback", async ({ status, signedOut }) => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const api = fakeApiFetch({ "/api/rooms/room_a/reactions?seqs=1": held.promise });
  const client = createApiClient({ fetch: api.fetch });
  let oldCalls = 0;
  let currentCalls = 0;
  const { result, rerender } = renderHook(
    ({ onSignedOut }) => useMessageReactions(client, "room_a", [message], onSignedOut),
    {
      initialProps: {
        onSignedOut: () => {
          oldCalls++;
        },
      },
    },
  );
  rerender({
    onSignedOut: () => {
      currentCalls++;
    },
  });
  await act(async () => {
    held.resolve({ status, body: {} });
  });
  await waitFor(() => expect(result.current.failed).toBe(true));
  expect(oldCalls).toBe(0);
  expect(currentCalls).toBe(signedOut);
  expect(api.requests).toHaveLength(1);
});

// fails if: an obsolete read reports an error or signs out after the person has switched conversations
it("switching conversations aborts the old read and ignores its failure", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const api = fakeApiFetch({
    "/api/rooms/room_a/reactions?seqs=1": held.promise,
    "/api/rooms/room_b/reactions?seqs=1": { status: 200, body: { lastSeq: 1, reactions: [] } },
  });
  const client = createApiClient({ fetch: api.fetch });
  let signedOut = 0;
  const { result, rerender } = renderHook(
    ({ roomId }) =>
      useMessageReactions(client, roomId, [message], () => {
        signedOut++;
      }),
    { initialProps: { roomId: "room_a" } },
  );
  rerender({ roomId: "room_b" });
  expect(api.signals[0]?.aborted).toBe(true);
  await act(async () => {
    held.resolve({ status: 401, body: {} });
  });
  await waitFor(() => expect(api.requests).toHaveLength(2));
  expect(result.current.failed).toBe(false);
  expect(signedOut).toBe(0);
  expect(result.current.current.get(1)).toEqual([]);
});

// fails if: retry responses overwrite a snapshot with a greater cursor merely because the old request finished later
it("a newer snapshot wins when two retries finish in reverse order", async () => {
  const old = Promise.withResolvers<{ status: number; body: unknown }>();
  const api = fakeApiFetch({
    "/api/rooms/room_a/reactions?seqs=1": [
      old.promise,
      { status: 200, body: { lastSeq: 12, reactions: [{ messageSeq: 1, userId, emoji: "🙏" }] } },
    ],
  });
  const client = createApiClient({ fetch: api.fetch });
  const { result } = renderHook(() => useMessageReactions(client, "room_a", [message], () => undefined));
  act(() => result.current.retry());
  await waitFor(() => expect(result.current.current.get(1)).toEqual([{ messageSeq: 1, userId, emoji: "🙏" }]));
  await act(async () => {
    old.resolve({ status: 200, body: { lastSeq: 10, reactions: [{ messageSeq: 1, userId, emoji: "👍" }] } });
  });
  expect(result.current.current.get(1)).toEqual([{ messageSeq: 1, userId, emoji: "🙏" }]);
});

// fails if: the first HTTP request finishing last replaces a later choice or withdrawal from the same person
it("rapid writes and live events are reconciled by seq rather than arrival order", async () => {
  const early = Promise.withResolvers<{ status: number; body: unknown }>();
  const later = Promise.withResolvers<{ status: number; body: unknown }>();
  const removed: RoomEvent = {
    ...changed,
    seq: 12,
    eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000012",
    payload: { messageSeq: 1, emoji: null },
  };
  const other: RoomEvent = {
    ...changed,
    seq: 13,
    eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000013",
    author: { type: "user", id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b7" },
    payload: { messageSeq: 1, emoji: "👀" },
  };
  const api = fakeApiFetch({
    "/api/rooms/room_a/reactions?seqs=1": { status: 200, body: { lastSeq: 1, reactions: [] } },
    "POST /api/rooms/room_a/reactions": [early.promise, later.promise],
  });
  const client = createApiClient({ fetch: api.fetch });
  const initialEvents: RoomEvent[] = [message];
  const { result, rerender } = renderHook(
    ({ events }: { events: RoomEvent[] }) => useMessageReactions(client, "room_a", events, () => undefined),
    { initialProps: { events: initialEvents } },
  );
  const saves: Promise<void>[] = [];
  act(() => {
    saves.push(result.current.change(1, "✅", changed.eventId), result.current.change(1, null, removed.eventId));
  });
  await act(async () => {
    later.resolve({ status: 201, body: removed });
    await saves[1];
  });
  await act(async () => {
    early.resolve({ status: 201, body: changed });
    await saves[0];
  });
  expect(result.current.current.get(1)).toEqual([]);
  rerender({ events: [message, other, removed, changed] });
  expect(result.current.current.get(1)).toEqual([
    { messageSeq: 1, userId: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b7", emoji: "👀" },
  ]);
});

// fails if: a failed sequence remains marked as read when an older/newer message causes another snapshot request
it("a failed sequence is requested again together with newly loaded messages", async () => {
  const api = fakeApiFetch({
    "/api/rooms/room_a/reactions?seqs=1": new TypeError("offline"),
    "/api/rooms/room_a/reactions?seqs=1%2C2": {
      status: 200,
      body: {
        lastSeq: 10,
        reactions: [
          { messageSeq: 1, userId, emoji: "👍" },
          { messageSeq: 2, userId, emoji: "👀" },
        ],
      },
    },
  });
  const client = createApiClient({ fetch: api.fetch });
  const initialEvents: RoomEvent[] = [message];
  const { result, rerender } = renderHook(
    ({ events }) => useMessageReactions(client, "room_a", events, () => undefined),
    { initialProps: { events: initialEvents } },
  );
  await waitFor(() => expect(result.current.failed).toBe(true));
  rerender({ events: [message, { ...message, seq: 2 }] });
  await waitFor(() => expect(result.current.current.get(1)).toEqual([{ messageSeq: 1, userId, emoji: "👍" }]));
  expect(result.current.current.get(2)).toEqual([{ messageSeq: 2, userId, emoji: "👀" }]);
  expect(api.requests).toEqual([
    "GET /api/rooms/room_a/reactions?seqs=1",
    "GET /api/rooms/room_a/reactions?seqs=1%2C2",
  ]);
});

// fails if: changing the API client for the same Room preserves the previous session's snapshots or confirmations
it("changing clients scopes both snapshots and confirmed choices to the new reading", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const before = fakeApiFetch({
    "/api/rooms/room_a/reactions?seqs=1": {
      status: 200,
      body: { lastSeq: 10, reactions: [{ messageSeq: 1, userId, emoji: "👍" }] },
    },
    "POST /api/rooms/room_a/reactions": { status: 201, body: changed },
  });
  const after = fakeApiFetch({
    "/api/rooms/room_a/reactions?seqs=1": held.promise,
    "POST /api/rooms/room_a/reactions": {
      status: 201,
      body: {
        ...changed,
        seq: 2,
        author: { type: "user", id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b7" },
        payload: { messageSeq: 1, emoji: "👀" },
      },
    },
  });
  const { result, rerender } = renderHook(
    ({ client }) => useMessageReactions(client, "room_a", [message], () => undefined),
    { initialProps: { client: createApiClient({ fetch: before.fetch }) } },
  );
  await waitFor(() => expect(result.current.current.get(1)).toEqual([{ messageSeq: 1, userId, emoji: "👍" }]));
  await act(async () => {
    await result.current.change(1, "✅", changed.eventId);
  });
  rerender({ client: createApiClient({ fetch: after.fetch }) });
  expect(result.current.current.get(1)).toEqual([]);
  await act(async () => {
    await result.current.change(1, "👀", "0199e5c2-7f3a-7b4c-8d5e-000000000002");
  });
  expect(result.current.current.get(1)).toEqual([
    { messageSeq: 1, userId: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b7", emoji: "👀" },
  ]);
  await act(async () => {
    held.resolve({ status: 200, body: { lastSeq: 1, reactions: [] } });
  });
  expect(result.current.current.get(1)).toEqual([
    { messageSeq: 1, userId: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b7", emoji: "👀" },
  ]);
});

// fails if: a pending write uses an obsolete signed-out callback after a rerender
it("an expired write uses the current signed-out callback", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const api = fakeApiFetch({
    "/api/rooms/room_a/reactions?seqs=1": { status: 200, body: { lastSeq: 1, reactions: [] } },
    "POST /api/rooms/room_a/reactions": held.promise,
  });
  const client = createApiClient({ fetch: api.fetch });
  let oldCalls = 0;
  let newCalls = 0;
  const { result, rerender } = renderHook(
    ({ onSignedOut }) => useMessageReactions(client, "room_a", [message], onSignedOut),
    {
      initialProps: {
        onSignedOut: () => {
          oldCalls++;
        },
      },
    },
  );
  let saved: Promise<void> | undefined;
  act(() => {
    saved = result.current.change(1, "✅", changed.eventId);
  });
  const settled = saved?.catch(() => undefined);
  rerender({
    onSignedOut: () => {
      newCalls++;
    },
  });
  await act(async () => {
    held.resolve({ status: 401, body: {} });
    await settled;
  });
  expect(oldCalls).toBe(0);
  expect(newCalls).toBe(1);
});

// fails if: the initial pending read flashes a failure before any response has arrived
it("a pending initial read never reports a failure on any render", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const api = fakeApiFetch({ "/api/rooms/room_a/reactions?seqs=1": held.promise });
  const client = createApiClient({ fetch: api.fetch });
  const failures: boolean[] = [];
  renderHook(() => {
    const state = useMessageReactions(client, "room_a", [message], () => undefined);
    failures.push(state.failed);
  });
  expect(failures.length).toBeGreaterThan(0);
  expect(failures).not.toContain(true);
  await act(async () => {
    held.resolve({ status: 200, body: { lastSeq: 1, reactions: [] } });
  });
  expect(failures).not.toContain(true);
});

// fails if: a late confirmation from the old Room erases a choice confirmed in the newly opened Room
it("an old confirmation cannot erase the new conversation's confirmed choice", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const newer: RoomEvent = {
    ...changed,
    seq: 2,
    eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000002",
    payload: { messageSeq: 1, emoji: "👀" },
  };
  const api = fakeApiFetch({
    "/api/rooms/room_a/reactions?seqs=1": { status: 200, body: { lastSeq: 1, reactions: [] } },
    "/api/rooms/room_b/reactions?seqs=1": { status: 200, body: { lastSeq: 1, reactions: [] } },
    "POST /api/rooms/room_a/reactions": held.promise,
    "POST /api/rooms/room_b/reactions": { status: 201, body: newer },
  });
  const client = createApiClient({ fetch: api.fetch });
  const { result, rerender } = renderHook(
    ({ roomId }) => useMessageReactions(client, roomId, [message], () => undefined),
    { initialProps: { roomId: "room_a" } },
  );
  let oldSave: Promise<void> | undefined;
  act(() => {
    oldSave = result.current.change(1, "✅", changed.eventId);
  });
  rerender({ roomId: "room_b" });
  await act(async () => {
    await result.current.change(1, "👀", newer.eventId);
  });
  expect(result.current.current.get(1)).toEqual([{ messageSeq: 1, userId, emoji: "👀" }]);
  await act(async () => {
    held.resolve({ status: 201, body: changed });
    await oldSave;
  });
  expect(result.current.current.get(1)).toEqual([{ messageSeq: 1, userId, emoji: "👀" }]);
});
