import {
  fromPublicId,
  Problem,
  RealtimeRoomEnded,
  RealtimeRoomEvent,
  RoomCreatedResponse,
  RoomEvent,
  WorkspaceResponse,
} from "@agora/contracts";
import { joinRoom, joinWorkspace, leaveRoom, makeTestDeps, signIn, unreachableRedis } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";
import { openSse, type SseFrame } from "../testing/read-sse.ts";

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const carl = { subject: "google-carl", email: "carl@globex.test", name: "Carl" };

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;

const json = (session: Headers) => ({ ...Object.fromEntries(session), "content-type": "application/json" });
const eventIdOf = (n: number) => `0199e5c2-7f3a-7b4c-8d5e-${n.toString().padStart(12, "0")}`;

/** Ada's workspace and Room. */
async function acmeRoom(app: App, deps: TestDeps, account = ada, workspaceName = "Acme") {
  const session = await signIn(deps, "google", account);
  const created = await app.request("/workspaces", {
    method: "POST",
    headers: json(session),
    body: JSON.stringify({ name: workspaceName }),
  });
  const workspace = await expectJson(created, 201, WorkspaceResponse);
  return { session, workspace, room: await newRoom(app, session, "Product launch") };
}

async function newRoom(app: App, session: Headers, name: string) {
  const res = await app.request("/rooms", { method: "POST", headers: json(session), body: JSON.stringify({ name }) });
  return expectJson(res, 201, RoomCreatedResponse);
}

/** Bea, a person of Ada's workspace; in the Room only when `inRoom`. */
async function beaIn(deps: TestDeps, workspaceId: string, roomId: string, inRoom: boolean) {
  const session = await signIn(deps, "google", bea);
  await joinWorkspace(deps, session, fromPublicId("workspace", workspaceId) ?? "", "member");
  if (inRoom) await joinRoom(deps, session, fromPublicId("room", roomId) ?? "");
  return session;
}

async function post(app: App, session: Headers, roomId: string, n: number) {
  const res = await app.request(`/rooms/${roomId}/messages`, {
    method: "POST",
    headers: json(session),
    body: JSON.stringify({ eventId: eventIdOf(n), text: `message ${n}` }),
  });
  return expectJson(res, 201, RoomEvent);
}

const stream = (app: App, session: Headers, query: string, headers: Record<string, string> = {}) =>
  app.request(`/realtime?${query}`, { headers: { ...Object.fromEntries(session), ...headers } });

/** `[seq, text]` of each Room event frame, checking that the SSE id is the seq. */
function seqsAndTexts(frames: SseFrame[]) {
  return frames.map((frame) => {
    expect(frame.event).toBe("room.event");
    const { event } = RealtimeRoomEvent.parse(JSON.parse(frame.data ?? ""));
    expect(frame.id).toBe(String(event.seq));
    return [event.seq, event.payload.text];
  });
}

// fails if: a reconnection with Last-Event-ID loses, repeats or reorders what was written while it was down
it("reconnecting with Last-Event-ID receives exactly the events written while disconnected, in order, then live ones", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, room } = await acmeRoom(app, deps);
  for (const n of [1, 2, 3]) await post(app, session, room.id, n);

  const first = await stream(app, session, `room=${room.id}`);
  expect(first.status).toBe(200);
  expect(first.headers.get("content-type")).toContain("text/event-stream");
  const sse = openSse(first);
  const [ready] = await sse.events(1);
  expect(ready).toEqual({ event: "ready", data: JSON.stringify({ rooms: [{ roomId: room.id, lastSeq: 3 }] }) });
  await post(app, session, room.id, 4);
  expect(seqsAndTexts(await sse.events(1))).toEqual([[4, "message 4"]]);
  await sse.close();

  for (const n of [5, 6, 7]) await post(app, session, room.id, n);
  const again = openSse(await stream(app, session, `room=${room.id}`, { "Last-Event-ID": "4" }));

  const [readyAgain, ...missed] = await again.events(4);
  expect(readyAgain).toEqual({ event: "ready", data: JSON.stringify({ rooms: [{ roomId: room.id, lastSeq: 7 }] }) });
  expect(seqsAndTexts(missed)).toEqual([
    [5, "message 5"],
    [6, "message 6"],
    [7, "message 7"],
  ]);
  await post(app, session, room.id, 8);
  expect(seqsAndTexts(await again.events(1))).toEqual([[8, "message 8"]]);
  await again.close();
});

// fails if: a long disconnection loses or repeats part of what was written meanwhile
it("a client that was away while 50 messages were written receives the 50, in order and once each", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, room } = await acmeRoom(app, deps);
  for (const n of [1, 2, 3, 4]) await post(app, session, room.id, n);

  for (let n = 5; n <= 54; n += 1) await post(app, session, room.id, n);
  const sse = openSse(await stream(app, session, `room=${room.id}:4`));

  const [, ...missed] = await sse.events(51);
  expect(seqsAndTexts(missed)).toEqual(Array.from({ length: 50 }, (_, i) => [i + 5, `message ${i + 5}`]));
  await post(app, session, room.id, 55);
  expect(seqsAndTexts(await sse.events(1))).toEqual([[55, "message 55"]]);
  await sse.close();
});

// fails if: the stream sends old events when the client gave no position, instead of only the current seq
it("without Last-Event-ID or a last seen seq, the stream gives the current seq and sends no old event", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, room } = await acmeRoom(app, deps);
  for (const n of [1, 2]) await post(app, session, room.id, n);

  const sse = openSse(await stream(app, session, `room=${room.id}`));
  const [ready] = await sse.events(1);
  await post(app, session, room.id, 3);

  expect(JSON.parse(ready?.data ?? "")).toEqual({ rooms: [{ roomId: room.id, lastSeq: 2 }] });
  expect(seqsAndTexts(await sse.events(1))).toEqual([[3, "message 3"]]);
  await sse.close();
});

// fails if: a message written through one instance does not reach a person connected to another one
it("a message written through one instance reaches a member connected to another instance", async () => {
  const deps = makeTestDeps();
  const first = createApp(deps);
  const { session: adaSession, workspace, room } = await acmeRoom(first, deps);
  const beaSession = await beaIn(deps, workspace.id, room.id, true);
  // Another process: its own Redis connections, the same Postgres and Redis server. Created after the sign-ins,
  // because each makeTestDeps installs its own fake of the login providers.
  const second = createApp(makeTestDeps());
  const sse = openSse(await stream(first, adaSession, `room=${room.id}`));
  await sse.events(1);

  await post(second, beaSession, room.id, 1);

  const [frame] = await sse.events(1);
  const delivered = RealtimeRoomEvent.parse(JSON.parse(frame?.data ?? ""));
  expect(delivered.roomId).toBe(room.id);
  expect(delivered.event.payload.text).toBe("message 1");
  expect(fromPublicId("user", delivered.event.author.id)).toBeDefined();
  await sse.close();
});

// fails if: a notice lost by Redis leaves a hole, or the next notice delivers only its own event
it("when the notice of an event is lost, the next event brings both, in order", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, room } = await acmeRoom(app, deps);
  // An instance whose Redis is down: it stores the event, and its notice is lost.
  const cutOff = createApp(makeTestDeps({ redis: unreachableRedis() }));
  const sse = openSse(await stream(app, session, `room=${room.id}`));
  await sse.events(1);

  await post(cutOff, session, room.id, 1);
  await post(app, session, room.id, 2);

  expect(seqsAndTexts(await sse.events(2))).toEqual([
    [1, "message 1"],
    [2, "message 2"],
  ]);
  await sse.close();
});

// fails if: one connection cannot follow several Rooms, or mixes up which Room an event belongs to
it("one connection follows several Rooms and says which Room each event is from", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, room } = await acmeRoom(app, deps);
  const other = await newRoom(app, session, "Hiring");
  await post(app, session, other.id, 1);

  const sse = openSse(await stream(app, session, `room=${room.id}&room=${other.id}:0`));
  const [ready, replayed] = await sse.events(2);
  await post(app, session, room.id, 2);
  const [live] = await sse.events(1);

  expect(JSON.parse(ready?.data ?? "")).toEqual({
    rooms: [
      { roomId: room.id, lastSeq: 0 },
      { roomId: other.id, lastSeq: 1 },
    ],
  });
  expect(RealtimeRoomEvent.parse(JSON.parse(replayed?.data ?? "")).roomId).toBe(other.id);
  expect(RealtimeRoomEvent.parse(JSON.parse(live?.data ?? ""))).toMatchObject({
    roomId: room.id,
    event: { seq: 1, payload: { text: "message 2" } },
  });
  await sse.close();
});

// fails if: the stream opens without a session
it("a connection without a valid session is refused with 401, not a stream", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { room } = await acmeRoom(app, deps);

  const res = await app.request(`/realtime?room=${room.id}`, { headers: { cookie: "agora.session_token=forged" } });

  expect((await expectJson(res, 401, Problem)).code).toBe("unauthorized");
});

// fails if: a person follows a Room they are not an active member of, in their workspace or in another one
it.each([
  { name: "a person of the workspace who is not in the Room", who: "bea" },
  { name: "a person of another workspace", who: "carl" },
])("subscribing as $name is refused with 404 and the refusal is logged", async ({ who }) => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session: adaSession, workspace, room } = await acmeRoom(app, deps);
  const outsider =
    who === "bea"
      ? await beaIn(deps, workspace.id, room.id, false)
      : (await acmeRoom(app, deps, carl, "Globex")).session;
  await post(app, adaSession, room.id, 1);

  const res = await stream(app, outsider, `room=${room.id}:0`);

  expect((await expectJson(res, 404, Problem)).code).toBe("not_found");
  expect(deps.logger.lines).toContainEqual(
    expect.objectContaining({ msg: "room subscription refused", roomId: room.id, reason: "room_not_found" }),
  );
});

// fails if: one refused Room lets the others of the same connection through
it("a connection with one Room the person is not in is refused as a whole", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session: adaSession, workspace, room } = await acmeRoom(app, deps);
  const beaSession = await beaIn(deps, workspace.id, room.id, true);
  const adaOnly = await newRoom(app, adaSession, "Ada only");

  const res = await stream(app, beaSession, `room=${room.id}&room=${adaOnly.id}`);

  expect(res.status).toBe(404);
});

// fails if: a person removed from the Room keeps receiving its events until they disconnect
it("a member removed from the Room stops receiving its events at once, and the stream says so", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session: adaSession, workspace, room } = await acmeRoom(app, deps);
  const beaSession = await beaIn(deps, workspace.id, room.id, true);
  const sse = openSse(await stream(app, beaSession, `room=${room.id}`));
  await sse.events(1);
  await post(app, adaSession, room.id, 1);
  expect(seqsAndTexts(await sse.events(1))).toEqual([[1, "message 1"]]);

  await leaveRoom(deps, beaSession, fromPublicId("room", room.id) ?? "");
  await post(app, adaSession, room.id, 2);

  const [ended] = await sse.events(1);
  expect(ended?.event).toBe("room.ended");
  expect(RealtimeRoomEnded.parse(JSON.parse(ended?.data ?? ""))).toEqual({ roomId: room.id, reason: "not_a_member" });
  expect(await sse.ended()).toBe(true);
});

// fails if: an idle connection sends nothing, so a proxy closes it (ADR-0021)
it("an idle connection receives a comment line at every heartbeat", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps, { realtime: { heartbeatMs: 20 } });
  const { session, room } = await acmeRoom(app, deps);
  const sse = openSse(await stream(app, session, `room=${room.id}`));
  await sse.events(1);

  expect(await sse.frame()).toEqual({ comment: "ping" });
  expect(await sse.frame()).toEqual({ comment: "ping" });
  await sse.close();
});

// fails if: the server keeps a stream open past the proxy's limit, so the proxy cuts it instead (ADR-0021)
it("the server closes the stream after its lifetime, and the subscription is released", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps, { realtime: { maxStreamMs: 50 } });
  const { session, room } = await acmeRoom(app, deps);
  const sse = openSse(await stream(app, session, `room=${room.id}`));
  await sse.events(1);

  expect(await sse.ended()).toBe(true);
  await expect
    .poll(() => deps.logger.lines.filter((line) => line.msg === "room subscription ended"))
    .toEqual([expect.objectContaining({ roomId: room.id, reason: "closed" })]);
});

// fails if: a client that goes away leaves its subscription behind
it("closing the connection from the client releases the subscription", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, room } = await acmeRoom(app, deps);
  const sse = openSse(await stream(app, session, `room=${room.id}`));
  await sse.events(1);

  await sse.close();

  await expect
    .poll(() => deps.logger.lines.filter((line) => line.msg === "realtime stream closed"))
    .toEqual([expect.objectContaining({ reason: "client" })]);
  expect(deps.logger.lines).toContainEqual(
    expect.objectContaining({ msg: "room subscription ended", roomId: room.id, reason: "closed" }),
  );
});

// fails if: a malformed subscription opens a stream instead of saying what is wrong
it.each([
  { name: "no Room", query: "" },
  {
    name: "the same Room twice",
    query: "room=room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1&room=room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1",
  },
  { name: "a position that is not a number", query: "room=room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1:abc" },
])("a subscription with $name is refused with 400", async ({ query }) => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session } = await acmeRoom(app, deps);

  const res = await stream(app, session, query);

  expect((await expectJson(res, 400, Problem)).code).toBe("validation_failed");
});
