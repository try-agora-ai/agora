import { expect, it } from "vitest";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { archiveRoom, createApiClient, fetchRooms, postMessage, restoreRoom } from "./api.ts";

// #441: the calls of the archive screens.

const ROOM = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const EVENT_ID = "0199e5c2-7f3a-7b4c-8d5e-00000000000a";
const LISTED = { id: ROOM, name: "Launch", createdAt: "2026-10-02T10:00:00.000Z" };
const event = (type: string) => ({
  seq: 3,
  eventId: EVENT_ID,
  type,
  author: { type: "user", id: "user_0199e5c2-7f3a-7b4c-8d5e-00000000000b" },
  payload: {},
  createdAt: "2026-10-02T10:00:00.000Z",
});
const conflict = (code: string) => ({
  status: 409,
  body: { type: "about:blank", title: "Conflict", status: 409, code, detail: `Refused: ${code}.` },
});

// fails if: the filter "Archived" reads the person's other Rooms, or the list reads the archived ones
it("the archived Rooms are read apart from the others", async () => {
  const api = fakeApiFetch({
    "/api/rooms": { status: 200, body: { rooms: [] } },
    "/api/rooms?archived=true": { status: 200, body: { rooms: [LISTED] } },
  });
  const client = createApiClient({ fetch: api.fetch });

  const archived = await fetchRooms(client, undefined, { archived: "true" });
  const rest = await fetchRooms(client);

  expect(archived.ok && archived.value.rooms.map((room) => room.name)).toEqual(["Launch"]);
  expect(rest.ok && rest.value.rooms).toEqual([]);
  expect(api.requests).toEqual(["GET /api/rooms?archived=true", "GET /api/rooms"]);
});

// fails if: a reading of the Rooms left behind cannot be canceled
it("a reading of the Rooms goes with the signal that cancels it", async () => {
  const api = fakeApiFetch({ "/api/rooms": { status: 200, body: { rooms: [] } } });
  const controller = new AbortController();

  await fetchRooms(createApiClient({ fetch: api.fetch }), controller.signal);
  controller.abort();

  expect(api.signals[0]?.aborted).toBe(true);
});

// fails if: archiving or restoring goes to another address, or without the eventId
it("archiving and restoring send the eventId to their own addresses and answer the event", async () => {
  const api = fakeApiFetch({
    [`POST /api/rooms/${ROOM}/archive`]: { status: 201, body: event("room.archived") },
    [`POST /api/rooms/${ROOM}/restore`]: { status: 201, body: event("room.restored") },
  });
  const client = createApiClient({ fetch: api.fetch });

  const archived = await archiveRoom(client, ROOM, { eventId: EVENT_ID });
  const restored = await restoreRoom(client, ROOM, { eventId: EVENT_ID });

  expect(archived.ok && archived.value.type).toBe("room.archived");
  expect(restored.ok && restored.value.type).toBe("room.restored");
  expect(api.bodies).toEqual([{ eventId: EVENT_ID }, { eventId: EVENT_ID }]);
});

// fails if: a message refused because the Room was archived, or for too many agents, is not a refusal with its code;
// or another conflict without a mention is
it.each([
  ["room_archived", { ok: false, failure: "refused", message: "Refused: room_archived.", code: "room_archived" }],
  ["too_many_agents", { ok: false, failure: "refused", message: "Refused: too_many_agents.", code: "too_many_agents" }],
  ["event_id_conflict", { ok: false, failure: "unexpected" }],
])("a message refused with %s answers %o", async (code, expected) => {
  const api = fakeApiFetch({ [`POST /api/rooms/${ROOM}/messages`]: conflict(code) });

  expect(
    await postMessage(createApiClient({ fetch: api.fetch }), ROOM, { eventId: EVENT_ID, text: "ship it" }),
  ).toEqual(expected);
});

// fails if: a conflict whose body is not a problem is taken for a refusal
it("a conflict without a problem in its body is unexpected", async () => {
  const api = fakeApiFetch({ [`POST /api/rooms/${ROOM}/messages`]: { status: 409, body: { nope: true } } });

  expect(
    await postMessage(createApiClient({ fetch: api.fetch }), ROOM, { eventId: EVENT_ID, text: "ship it" }),
  ).toEqual({
    ok: false,
    failure: "unexpected",
  });
});
