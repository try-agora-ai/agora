import { expect, it } from "vitest";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import {
  createApiClient,
  createConversation,
  deleteConversation,
  fetchConversation,
  fetchConversations,
  renameConversation,
} from "./api.ts";

// ADR-0086, #801: what each answer of `/conversations` means to the screens.

const ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const OTHER = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2";
const SUMMARY = { id: ID, title: "Plan", createdAt: "2026-10-05T10:00:00.000Z", agentId: null };
const client = (routes: Parameters<typeof fakeApiFetch>[0]) => {
  const api = fakeApiFetch(routes);
  return { api, client: createApiClient({ fetch: api.fetch }) };
};
const down = new TypeError("Failed to fetch");
const refused = {
  status: 400,
  body: { type: "about:blank", title: "Invalid", status: 400, code: "validation_failed", detail: "Enter a title." },
};

// fails if: the first page asks for a cursor, the next one loses it, or a signal does not reach the reading
it("the list asks for the page after the cursor, and only then", async () => {
  const { api, client: c } = client({
    "/api/conversations": { status: 200, body: { conversations: [SUMMARY], next: ID } },
    [`/api/conversations?before=${ID}`]: { status: 200, body: { conversations: [] } },
  });
  const reading = new AbortController();
  expect(await fetchConversations(c, undefined, reading.signal)).toEqual({
    ok: true,
    value: { conversations: [SUMMARY], next: ID },
  });
  expect(await fetchConversations(c, ID)).toEqual({ ok: true, value: { conversations: [] } });
  expect(api.requests).toEqual(["GET /api/conversations", `GET /api/conversations?before=${ID}`]);
  reading.abort();
  expect(api.signals[0]?.aborted).toBe(true);
});

// fails if: an answer other than 200 reads as a conversation, or as another failure than the screens handle
it.each([
  [404, "not_found"],
  [400, "not_found"],
  [401, "unauthenticated"],
  [500, "unavailable"],
])("one conversation answered %i reads as %s", async (status, failure) => {
  const { client: c } = client({ [`/api/conversations/${ID}`]: { status, body: {} } });
  expect(await fetchConversation(c, ID)).toEqual({ ok: false, failure });
});

it("one conversation reads with its last seq, by a signal, and a network failure as unreachable", async () => {
  const body = { ...SUMMARY, lastSeq: 3 };
  const { api, client: c } = client({
    [`/api/conversations/${ID}`]: { status: 200, body },
    [`/api/conversations/${OTHER}`]: down,
  });
  const reading = new AbortController();
  expect(await fetchConversation(c, ID, reading.signal)).toEqual({ ok: true, value: body });
  reading.abort();
  expect(api.signals[0]?.aborted).toBe(true);
  expect(await fetchConversation(c, OTHER)).toEqual({ ok: false, failure: "unreachable" });
});

// fails if: a conversation without a title sends one, or the title is lost
it("creating sends the title only when there is one", async () => {
  const { api, client: c } = client({ "POST /api/conversations": { status: 201, body: SUMMARY } });
  await createConversation(c, undefined);
  await createConversation(c, "Plan");
  expect(api.bodies).toEqual([{}, { title: "Plan" }]);
});

// fails if: a refusal loses its message, a missing conversation or a failure reads as renamed
it.each([
  [refused, { ok: false, failure: "refused", message: "Enter a title.", code: "validation_failed" }],
  [
    { status: 404, body: {} },
    { ok: false, failure: "not_found" },
  ],
  [
    { status: 401, body: {} },
    { ok: false, failure: "unauthenticated" },
  ],
  [
    { status: 500, body: {} },
    { ok: false, failure: "unavailable" },
  ],
  [down, { ok: false, failure: "unreachable" }],
  [
    { status: 200, body: SUMMARY },
    { ok: true, value: SUMMARY },
  ],
])("renaming answered %j reads as %j", async (reply, expected) => {
  const { client: c } = client({ [`PATCH /api/conversations/${ID}`]: reply });
  expect(await renameConversation(c, ID, "Plan")).toMatchObject(expected);
});

// fails if: deleting reads any answer as done
it.each([
  [
    { status: 204, body: null },
    { ok: true, value: null },
  ],
  [
    { status: 404, body: {} },
    { ok: false, failure: "not_found" },
  ],
  [
    { status: 401, body: {} },
    { ok: false, failure: "unauthenticated" },
  ],
  [
    { status: 500, body: {} },
    { ok: false, failure: "unavailable" },
  ],
  [
    { status: 499, body: {} },
    { ok: false, failure: "unexpected" },
  ],
  [down, { ok: false, failure: "unreachable" }],
])("deleting answered %j reads as %j", async (reply, expected) => {
  const { client: c } = client({ [`DELETE /api/conversations/${ID}`]: reply });
  expect(await deleteConversation(c, ID)).toEqual(expected);
});
