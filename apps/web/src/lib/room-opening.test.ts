import { waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { ROOM_A } from "@/testing/web-fixtures.ts";

// fails if: Markdown waits for Work's chunk or the API, adding another download to the cold opening's critical path.
it("downloads Markdown while the initial Room and history are still pending", async () => {
  vi.resetModules();
  const { startRoomOpening } = await import("./room-opening.ts");
  const { loadedMarkdown } = await import("./load-markdown.ts");
  const held = Promise.withResolvers<never>();
  const api = fakeApiFetch({
    [`/api/rooms/${ROOM_A.id}`]: held.promise,
    [`/api/rooms/${ROOM_A.id}/events`]: held.promise,
  });
  const controller = new AbortController();
  const opening = startRoomOpening(createApiClient({ fetch: api.fetch }), ROOM_A.id, controller.signal);
  try {
    await waitFor(() => expect(loadedMarkdown()).not.toBeNull());
    expect(api.requests).toEqual([`GET /api/rooms/${ROOM_A.id}`, `GET /api/rooms/${ROOM_A.id}/events`]);
  } finally {
    controller.abort();
    await Promise.all([opening.room, opening.history]);
  }
});

// fails if: the startup owner cancels while Work is still downloading and either API read remains alive.
it("cancels both reads when the startup signal aborts", async () => {
  const { startRoomOpening } = await import("./room-opening.ts");
  const held = Promise.withResolvers<never>();
  const api = fakeApiFetch({
    [`/api/rooms/${ROOM_A.id}`]: held.promise,
    [`/api/rooms/${ROOM_A.id}/events`]: held.promise,
  });
  const controller = new AbortController();
  const opening = startRoomOpening(createApiClient({ fetch: api.fetch }), ROOM_A.id, controller.signal);
  controller.abort();
  try {
    expect(api.signals.map((signal) => signal.aborted)).toEqual([true, true]);
  } finally {
    opening.controller.abort();
    await Promise.all([opening.room, opening.history]);
  }
});

// fails if (ADR-0086): a conversation opens with any power of a Room, a member other than its owner or a made-up title,
// or its reads outlive the signal
it("a conversation opens as a Room of its owner alone, with nothing to change in it", async () => {
  const { startConversationOpening } = await import("./room-opening.ts");
  const owner = {
    id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4",
    name: "Ada",
    email: "ada@example.com",
    photoVersion: null,
  };
  const id = ROOM_A.id;
  const summary = { id, title: null, createdAt: ROOM_A.createdAt, lastSeq: 4 };
  const api = fakeApiFetch({
    [`/api/conversations/${id}`]: { status: 200, body: summary },
    [`/api/rooms/${id}/events`]: { status: 200, body: { events: [], lastSeq: 4 } },
  });
  const parent = new AbortController();
  const opening = startConversationOpening(createApiClient({ fetch: api.fetch }), id, owner, parent.signal);
  expect(await opening.room).toEqual({
    ok: true,
    value: {
      id,
      name: "",
      createdAt: ROOM_A.createdAt,
      lastSeq: 4,
      members: [{ userId: owner.id, name: "Ada", photoVersion: null, role: "member", status: "active" }],
      agents: [],
      canRename: false,
      canManageMembers: false,
      canManageAgents: false,
      archived: false,
      canArchive: false,
      canRestore: false,
      canMarkMemory: false,
      canStartCall: false,
      canBringAgentToMeeting: false,
      turnTaking: "natural",
      canChangeTurnTaking: false,
      welcomeNewMembers: true,
      canChangeWelcome: false,
    },
  });
  await opening.history;
  expect(api.requests).toEqual([`GET /api/conversations/${id}`, `GET /api/rooms/${id}/events`]);
  parent.abort();
  expect(api.signals.every((signal) => signal.aborted)).toBe(true);
});

it("a conversation not found opens as not found", async () => {
  const { startConversationOpening } = await import("./room-opening.ts");
  const id = ROOM_A.id;
  const api = fakeApiFetch({
    [`/api/conversations/${id}`]: { status: 404, body: {} },
    [`/api/rooms/${id}/events`]: { status: 404, body: {} },
  });
  const opening = startConversationOpening(
    createApiClient({ fetch: api.fetch }),
    id,
    { id: "user_1", name: "Ada", email: "a@example.com", photoVersion: null },
    new AbortController().signal,
  );
  expect(await opening.room).toEqual({ ok: false, failure: "not_found" });
  await opening.history;
});
