import { expect, it } from "vitest";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { createApiClient, fetchMe, sendHeartbeat } from "./api.ts";

const STREAM = "0199e5c2-7f3a-7b4c-8d5e-00000000000a";
const ROOM = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const NOT_FOUND = { status: 404, body: { type: "about:blank", title: "Not found", status: 404, code: "not_found" } };
const ME = {
  user: { id: "user_0199e5c2-7f3a-7b4c-8d5e-00000000000b", name: "Ada", email: "ada@example.com", photoVersion: null },
  workspace: null,
};

// fails if: the client takes a response for success by its body alone, without checking the status
it.each([
  { status: 200, expected: { ok: true, value: ME } },
  { status: 500, expected: { ok: false, failure: "unavailable" } },
  { status: 404, expected: { ok: false, failure: "unexpected" } },
])(
  "a response with status $status and a body in the success format reads as $expected.ok",
  async ({ status, expected }) => {
    const api = fakeApiFetch({ "/api/me": { status, body: ME } });

    expect(await fetchMe(createApiClient({ fetch: api.fetch }))).toEqual(expected);
  },
);

// fails if: the tab cannot tell that the server no longer holds its stream, or takes a failure of the network or of
// the server for it and reopens the connection in a loop (ADR-0025)
it("a heartbeat answered 404 says the stream is gone, and any other failure keeps it", async () => {
  const api = fakeApiFetch({
    "POST /api/realtime/heartbeat": [NOT_FOUND, new TypeError("Failed to fetch"), { status: 500, body: {} }],
  });
  const client = createApiClient({ fetch: api.fetch });

  const answers = [
    await sendHeartbeat(client, STREAM, [ROOM]),
    await sendHeartbeat(client, STREAM, [ROOM]),
    await sendHeartbeat(client, STREAM, [ROOM]),
  ];

  expect(answers).toEqual(["stream_gone", "kept", "kept"]);
  expect(api.bodies).toEqual([
    { streamId: STREAM, rooms: [ROOM] },
    { streamId: STREAM, rooms: [ROOM] },
    { streamId: STREAM, rooms: [ROOM] },
  ]);
});

// fails if: a temporary server failure is mistaken for an invalid success body
it.each([429, 502, 503, 599])("a %i reading is unavailable regardless of its body", async (status) => {
  const api = fakeApiFetch({ "/api/me": { status, body: {} } });
  expect(await fetchMe(createApiClient({ fetch: api.fetch }))).toEqual({ ok: false, failure: "unavailable" });
});

// fails if: a success outside the contract stops being an unexpected response
it("a 200 reading outside the contract is unexpected", async () => {
  const api = fakeApiFetch({ "/api/me": { status: 200, body: {} } });
  expect(await fetchMe(createApiClient({ fetch: api.fetch }))).toEqual({ ok: false, failure: "unexpected" });
});
