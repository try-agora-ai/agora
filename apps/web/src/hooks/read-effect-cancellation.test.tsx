import type { RoomEvent } from "@agora/contracts";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { CollectionTree } from "@/components/agora/collection-tree.tsx";
import { ConnectionDocuments } from "@/components/agora/connection-documents.tsx";
import { SyncSelectionDialog } from "@/components/agora/sync-selection-dialog.tsx";
import { createApiClient } from "@/lib/api.ts";
import type { Connection } from "@/lib/connections.ts";
import { AcceptInvite } from "@/screens/AcceptInvite.tsx";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { ROOM_A, roomDetail, USER } from "@/testing/render-app.tsx";
import { useReplyCounts } from "./use-reply-counts.ts";
import { useRoomCollections } from "./use-room-collections.ts";
import { useRoomLog } from "./use-room-log.ts";
import { useRoomMembers } from "./use-room-members.ts";

const noop = () => undefined;
function held(routes: string[]) {
  const api = fakeApiFetch(Object.fromEntries(routes.map((url) => [url, Promise.withResolvers<never>().promise])));
  return { api, client: createApiClient({ fetch: api.fetch }) };
}
const connection: Connection = {
  id: "connection_a",
  kind: "notion",
  name: "Notion",
  state: "authorized",
  connectedBy: { id: USER.id, name: USER.name },
  connectedAt: "2026-10-03T12:00:00.000Z",
  account: { id: "notion-workspace", name: "Acme", email: "ada@example.com" },
};

// fails if: leaving a Connection's document panel leaves its first-page reading alive
it("unmount cancels the first page of Connection documents", async () => {
  const { api, client } = held(["/api/library/connections/connection_a/documents?list=cut&limit=3"]);
  const { unmount } = render(
    <ConnectionDocuments
      client={client}
      connectionId="connection_a"
      list="cut"
      total={1}
      failureText={() => "Failed"}
      onSignedOut={noop}
    />,
  );
  expect(api.signals).toHaveLength(1);
  unmount();
  expect(api.signals[0]?.aborted).toBe(true);
  await act(async () => undefined);
});

// fails if: closing the source selection leaves its root reading alive
it("unmount cancels the source selection's roots", async () => {
  const { api, client } = held(["/api/library/connections/connection_a/roots"]);
  const { unmount } = render(
    <SyncSelectionDialog
      client={client}
      connection={connection}
      failureText={() => "Failed"}
      onSignedOut={noop}
      onClose={noop}
      onSaved={noop}
      onCreateCollection={noop}
    />,
  );
  expect(api.signals).toHaveLength(1);
  unmount();
  expect(api.signals[0]?.aborted).toBe(true);
  await act(async () => undefined);
});

// fails if: leaving an invite leaves its read-only POST preview alive
it("unmount cancels the invite preview", async () => {
  const { api, client } = held(["POST /api/invites/preview"]);
  const { unmount } = render(
    <AcceptInvite
      client={client}
      user={USER}
      token="token"
      onJoined={noop}
      onLeave={noop}
      onSignOut={async () => null}
      onEmailLink={async () => "sent"}
    />,
  );
  await act(async () => undefined);
  expect(api.signals).toHaveLength(1);
  unmount();
  expect(api.signals[0]?.aborted).toBe(true);
  await act(async () => undefined);
});

// fails if: closing the Room's Collections panel leaves its reading alive
it("closing the Room Collections panel cancels its list", async () => {
  const { api, client } = held(["/api/rooms/room_a/collections"]);
  const { rerender, unmount } = renderHook(
    ({ open }) =>
      useRoomCollections({
        client,
        roomId: "room_a",
        open,
        log: { events: [], record: noop },
        failureText: () => "Failed",
        onSignedOut: noop,
      }),
    { initialProps: { open: true } },
  );
  expect(api.signals).toHaveLength(1);
  rerender({ open: false });
  expect(api.signals[0]?.aborted).toBe(true);
  unmount();
  await act(async () => undefined);
});

// fails if: leaving the Room leaves the reading that fills reply-count gaps alive
it("unmount cancels the reading of messages between a reply and its request", async () => {
  const { api, client } = held(["/api/rooms/room_a/events?after=1&before=3&limit=200"]);
  const reply: RoomEvent = {
    seq: 3,
    eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000003",
    type: "message.posted",
    author: { type: "user", id: USER.id },
    payload: { text: "Reply", replyToSeq: 1 },
    createdAt: "2026-10-02T10:00:00.000Z",
  };
  const { unmount } = renderHook(() => useReplyCounts(client, "room_a", [reply]));
  expect(api.signals).toHaveLength(1);
  unmount();
  expect(api.signals[0]?.aborted).toBe(true);
  await act(async () => undefined);
});

// fails if: any of the Room's event-driven candidate readings drops the Room's cancellation scope
it.each([false, true])(
  "leaving the Room cancels people, agent and Collection choices (dialog signal: %s)",
  async (withDialogSignal) => {
    const { api, client } = held([
      "/api/rooms/room_a/candidates",
      "/api/rooms/room_a/collections",
      "/api/agents",
      "/api/rooms/room_a/collections/linkable",
    ]);
    const { result, unmount } = renderHook(() => ({
      people: useRoomMembers({
        client,
        room: { id: "room_a", name: "Launch", createdAt: "2026-10-02T10:00:00.000Z", members: [] },
        user: USER,
        log: { events: [], record: noop },
        failureText: () => "Failed",
        onSignedOut: noop,
        onLeft: noop,
      }),
      collections: useRoomCollections({
        client,
        roomId: "room_a",
        open: false,
        log: { events: [], record: noop },
        failureText: () => "Failed",
        onSignedOut: noop,
      }),
    }));
    const dialog = new AbortController();
    const signal = withDialogSignal ? dialog.signal : undefined;
    const done = [
      result.current.people.loadCandidates(signal),
      result.current.people.loadAgentCandidates(signal),
      result.current.collections.loadLinkable(signal),
    ];
    expect(api.signals).toHaveLength(4);
    unmount();
    expect(api.signals.map((signal) => signal.aborted)).toEqual([true, true, true, true]);
    expect(dialog.signal.aborted).toBe(false);
    await act(async () => {
      await Promise.all(done);
    });
  },
);

// fails if: any history action drops the Room's cancellation scope after the initial page
it("leaving the Room cancels older history, quoted requests, navigation and refresh", async () => {
  const event: RoomEvent = {
    seq: 10,
    eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000010",
    type: "message.posted",
    author: { type: "user", id: USER.id },
    payload: { text: "Latest" },
    createdAt: "2026-10-02T10:00:00.000Z",
  };
  const api = fakeApiFetch({
    "/api/rooms/room_a/events": { status: 200, body: { events: [event], lastSeq: 10 } },
    "/api/rooms/room_a/events?before=10": Promise.withResolvers<never>().promise,
    "/api/rooms/room_a/events?after=0&limit=1": Promise.withResolvers<never>().promise,
    "/api/rooms/room_a/events?after=10": Promise.withResolvers<never>().promise,
  });
  const client = createApiClient({ fetch: api.fetch });
  const live = fakeRealtime();
  const { result, unmount } = renderHook(() =>
    useRoomLog({
      client,
      realtime: live.realtime,
      roomId: "room_a",
      openedAtSeq: undefined,
      failureText: () => "Failed",
      onSignedOut: noop,
      onRefused: noop,
      onEnded: noop,
    }),
  );
  await waitFor(() => expect(result.current.history.kind).toBe("loaded"));
  let done: Promise<unknown>[] = [];
  act(() => {
    done = [
      result.current.loadOlder(),
      result.current.fetchQuoted(1),
      result.current.loadThrough(1),
      result.current.refresh(),
    ];
  });
  expect(api.signals).toHaveLength(5);
  unmount();
  expect(api.signals.slice(1).map((signal) => signal.aborted)).toEqual([true, true, true, true]);
  await act(async () => {
    await Promise.all(done);
  });
});

// fails if: expanding the Collection editor's tree starts a reading outside its screen's lifetime
it("leaving the Collection tree cancels its expanded nodes", async () => {
  const { api, client } = held(["/api/library/data-sources/source_a/nodes"]);
  const { unmount } = render(
    <CollectionTree
      client={client}
      dataSources={[{ id: "source_a", name: "Wiki", kind: "notion" }]}
      picked={[]}
      setPicked={noop}
      messageOf={() => "Failed"}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Expand Wiki" }));
  expect(api.signals).toHaveLength(1);
  unmount();
  expect(api.signals[0]?.aborted).toBe(true);
  await act(async () => undefined);
});

// fails if: reading a Connection's document pagination drops the panel's lifetime
it("leaving the Connection documents cancels Show all", async () => {
  const api = fakeApiFetch({
    "/api/library/connections/connection_a/documents?list=cut&limit=3": {
      status: 200,
      body: { documents: [], nextCursor: "0199e5c2-7f3a-7b4c-8d5e-000000000020" },
    },
    "/api/library/connections/connection_a/documents?list=cut&after=0199e5c2-7f3a-7b4c-8d5e-000000000020&limit=50":
      Promise.withResolvers<never>().promise,
  });
  const { unmount } = render(
    <ConnectionDocuments
      client={createApiClient({ fetch: api.fetch })}
      connectionId="connection_a"
      list="cut"
      total={5}
      failureText={() => "Failed"}
      onSignedOut={noop}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Show all 5" }));
  expect(api.signals).toHaveLength(2);
  unmount();
  expect(api.signals[1]?.aborted).toBe(true);
  await act(async () => undefined);
});

// fails if: expanding a source starts child readings outside the selection dialog's lifetime
it("closing the source selection cancels the expanded children", async () => {
  const api = fakeApiFetch({
    "/api/library/connections/connection_a/roots": {
      status: 200,
      body: {
        roots: [{ id: "notion-0199e5c2-7f3a-7b4c-8d5e-000000000021", kind: "page", title: "Wiki", selected: false }],
        readAt: "2026-10-23T09:00:00.000Z",
        reading: false,
      },
    },
    "/api/library/connections/connection_a/children?nodeId=notion-0199e5c2-7f3a-7b4c-8d5e-000000000021&kind=page":
      Promise.withResolvers<never>().promise,
  });
  const { unmount } = render(
    <SyncSelectionDialog
      client={createApiClient({ fetch: api.fetch })}
      connection={connection}
      failureText={() => "Failed"}
      onSignedOut={noop}
      onClose={noop}
      onSaved={noop}
      onCreateCollection={noop}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Expand Wiki" }));
  expect(api.signals).toHaveLength(2);
  unmount();
  expect(api.signals[1]?.aborted).toBe(true);
  await act(async () => undefined);
});

// fails if: catching up a gap in the live log drops the Room's cancellation scope
it("leaving the Room cancels a live-log gap reading", async () => {
  const event: RoomEvent = {
    seq: 10,
    eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000010",
    type: "message.posted",
    author: { type: "user", id: USER.id },
    payload: { text: "Latest" },
    createdAt: "2026-10-02T10:00:00.000Z",
  };
  const api = fakeApiFetch({
    "/api/rooms/room_a/events": { status: 200, body: { events: [event], lastSeq: 10 } },
    "/api/rooms/room_a/events?after=10": Promise.withResolvers<never>().promise,
  });
  const client = createApiClient({ fetch: api.fetch });
  const live = fakeRealtime();
  const { result, unmount } = renderHook(() =>
    useRoomLog({
      client,
      realtime: live.realtime,
      roomId: "room_a",
      openedAtSeq: undefined,
      failureText: () => "Failed",
      onSignedOut: noop,
      onRefused: noop,
      onEnded: noop,
    }),
  );
  await waitFor(() => expect(result.current.history.kind).toBe("loaded"));
  act(() => result.current.record({ ...event, seq: 12, eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000012" }));
  await waitFor(() => expect(api.requests).toContain("GET /api/rooms/room_a/events?after=10"));
  unmount();
  expect(api.signals[1]?.aborted).toBe(true);
  await act(async () => undefined);
});

// fails if: leaving a Room cancels the outbox's still-needed reopening read and strands a later send
it("the outbox's reopening read stays alive when its Room view closes", async () => {
  const reply = Promise.withResolvers<{ status: number; body: unknown }>();
  const api = fakeApiFetch({
    [`/api/rooms/${ROOM_A.id}/events`]: { status: 200, body: { events: [], lastSeq: 0 } },
    [`POST /api/rooms/${ROOM_A.id}/messages`]: {
      status: 409,
      body: { type: "about:blank", title: "Reopen the Room", status: 409, code: "suspended_since_opened" },
    },
    [`/api/rooms/${ROOM_A.id}`]: reply.promise,
  });
  const client = createApiClient({ fetch: api.fetch });
  const live = fakeRealtime();
  const { result, unmount } = renderHook(() =>
    useRoomLog({
      client,
      realtime: live.realtime,
      roomId: ROOM_A.id,
      openedAtSeq: 0,
      failureText: () => "Failed",
      onSignedOut: noop,
      onRefused: noop,
      onEnded: noop,
    }),
  );
  await waitFor(() => expect(result.current.history.kind).toBe("loaded"));
  act(() => result.current.send("Written before the suspension"));
  await waitFor(() => expect(api.requests).toContain(`GET /api/rooms/${ROOM_A.id}`));
  const signal = api.signals[api.requests.indexOf(`GET /api/rooms/${ROOM_A.id}`)];
  unmount();
  expect(signal?.aborted).toBe(false);
  await act(async () => {
    reply.resolve(roomDetail(ROOM_A));
  });
});
