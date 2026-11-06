import { expect, it } from "vitest";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { changeReaction, createApiClient, fetchReactions } from "./api.ts";

const ROOM = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const USER = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1";
const ID = "0199e5c2-7f3a-7b4c-8d5e-000000000011";
const event = {
  seq: 11,
  eventId: ID,
  type: "reaction.changed",
  author: { type: "user", id: USER },
  payload: { messageSeq: 2, emoji: "👍" },
  createdAt: "2026-11-01T00:00:00.000Z",
};

// fails if: multi-message reads lose the comma, the target Room or the caller's cancellation
it("a reaction snapshot reads every requested message and cancels its transport", async () => {
  const body = { lastSeq: 11, reactions: [{ messageSeq: 2, userId: USER, emoji: "👍" }] };
  const api = fakeApiFetch({ [`/api/rooms/${ROOM}/reactions?seqs=2%2C7`]: { status: 200, body } });
  const controller = new AbortController();
  expect(await fetchReactions(createApiClient({ fetch: api.fetch }), ROOM, [2, 7], controller.signal)).toEqual({
    ok: true,
    value: body,
  });
  expect(api.requests).toEqual([`GET /api/rooms/${ROOM}/reactions?seqs=2%2C7`]);
  controller.abort();
  expect(api.signals[0]?.aborted).toBe(true);
});

// fails if: the body, null withdrawal, successful creation or idempotent replay is lost at the HTTP boundary
it.each([201, 200])("a write answered %i preserves the full confirmed event and input", async (status) => {
  const api = fakeApiFetch({ [`POST /api/rooms/${ROOM}/reactions`]: { status, body: event } });
  const client = createApiClient({ fetch: api.fetch });
  expect(await changeReaction(client, ROOM, { eventId: ID, messageSeq: 2, emoji: null })).toEqual({
    ok: true,
    value: event,
  });
  expect(api.requests).toEqual([`POST /api/rooms/${ROOM}/reactions`]);
  expect(api.bodies).toEqual([{ eventId: ID, messageSeq: 2, emoji: null }]);
});

// fails if: malformed success, refusal, expired session or a failed connection reads as a saved reaction
it.each([
  [{ status: 201, body: {} }, "unexpected"],
  [{ status: 401, body: {} }, "unauthenticated"],
  [{ status: 409, body: {} }, "unexpected"],
  [{ status: 500, body: {} }, "unavailable"],
  [new TypeError("offline"), "unreachable"],
] as const)("a failed write answered %j reads as %s", async (reply, failure) => {
  const api = fakeApiFetch({ [`POST /api/rooms/${ROOM}/reactions`]: reply });
  expect(
    await changeReaction(createApiClient({ fetch: api.fetch }), ROOM, { eventId: ID, messageSeq: 2, emoji: "👍" }),
  ).toEqual({ ok: false, failure });
});
