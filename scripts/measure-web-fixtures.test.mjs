import assert from "node:assert/strict";
import { test } from "node:test";
import { Problem, RoomEventsResponse, RoomResponse } from "../packages/contracts/src/index.ts";
import { fakeApi, message, PEER, ROOM_A } from "./measure-web-fixtures.mjs";

async function api(signedIn = true) {
  let handler;
  const state = await fakeApi(
    {
      route: async (_, route) => {
        handler = route;
      },
    },
    0,
    signedIn,
  );
  return {
    state,
    request: async (path, method = "GET", body = null) => {
      let result;
      await handler({
        request: () => ({
          url: () => `http://localhost/api${path}`,
          method: () => method,
          postData: () => JSON.stringify(body),
        }),
        fulfill: async (response) => {
          result = response;
        },
        abort: async () => {
          result = { aborted: true };
        },
      });
      return result;
    },
  };
}

// fails if: the long-room workload loses agent Markdown, returns every message initially, or pages in the wrong direction
test("network fixtures supply a contract-valid 500-message Room in pages of 50", async () => {
  const fake = await api();
  const detail = await fake.request(`/rooms/${ROOM_A.id}`);
  assert.equal(RoomResponse.parse(JSON.parse(detail.body)).members[1].userId, PEER);
  const first = RoomEventsResponse.parse(JSON.parse((await fake.request(`/rooms/${ROOM_A.id}/events`)).body));
  assert.equal(first.events.length, 50);
  assert.equal(first.events[0].seq, 451);
  assert.equal(first.events.at(-1).seq, 500);
  assert.equal(first.lastSeq, 500);
  const older = RoomEventsResponse.parse(
    JSON.parse((await fake.request(`/rooms/${ROOM_A.id}/events?before=451`)).body),
  );
  assert.equal(older.events[0].seq, 401);
  assert.equal(older.events.at(-1).seq, 450);
  const events = Array.from({ length: 500 }, (_, i) => message(i + 1));
  assert.equal(events.filter((event) => event.author.type === "agent").length, 166);
  assert.match(message(3).payload.text, /## Launch review/);
});

// fails if: unscripted calls escape to a real API, or read acknowledgements are counted as failures by the real client
test("the network edge counts reads, acknowledges with 204 and aborts unknown requests", async () => {
  const fake = await api();
  assert.equal((await fake.request(`/rooms/${ROOM_A.id}/read`, "POST", { seq: 500 })).status, 204);
  assert.equal(fake.state.reads, 1);
  assert.deepEqual(await fake.request("/unexpected"), { aborted: true });
  assert.deepEqual(fake.state.errors, ["GET /unexpected"]);
});

// fails if: the entry fixture returns an invented error code outside the real API contract
test("the signed-out entry receives a contract-valid unauthorized problem", async () => {
  const fake = await api(false);
  const response = await fake.request("/me");
  assert.equal(response.status, 401);
  assert.equal(Problem.safeParse(JSON.parse(response.body)).success, true);
  assert.equal(JSON.parse(response.body).code, "unauthorized");
});
