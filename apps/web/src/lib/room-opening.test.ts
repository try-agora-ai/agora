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
