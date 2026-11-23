import {
  fromPublicId,
  Problem,
  RoomCreatedResponse,
  RoomEvent,
  RoomEventsResponse,
  WorkspaceResponse,
} from "@agora/contracts";
import { joinRoom, joinWorkspace, makeTestDeps, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const carl = { subject: "google-carl", email: "carl@globex.test", name: "Carl" };

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;

const json = (session: Headers) => ({ ...Object.fromEntries(session), "content-type": "application/json" });
const eventIdOf = (n: number) => `0199e5c2-7f3a-7b4c-8d5e-${n.toString().padStart(12, "0")}`;

async function owner(app: App, deps: TestDeps, account: typeof ada, workspaceName: string) {
  const session = await signIn(deps, "google", account);
  const res = await app.request("/workspaces", {
    method: "POST",
    headers: json(session),
    body: JSON.stringify({ name: workspaceName }),
  });
  return { session, workspace: await expectJson(res, 201, WorkspaceResponse) };
}

/** Ada's workspace and Room. */
async function acmeRoom(app: App, deps: TestDeps) {
  const acme = await owner(app, deps, ada, "Acme");
  const res = await app.request("/rooms", {
    method: "POST",
    headers: json(acme.session),
    body: JSON.stringify({ name: "Product launch" }),
  });
  const room = await expectJson(res, 201, RoomCreatedResponse);
  return { ...acme, room };
}

/** Bea, a person of Ada's workspace; in the Room only when `inRoom`. */
async function beaIn(deps: TestDeps, workspaceId: string, roomId: string, inRoom: boolean) {
  const session = await signIn(deps, "google", bea);
  await joinWorkspace(deps, session, fromPublicId("workspace", workspaceId) ?? "", "member");
  if (inRoom) await joinRoom(deps, session, fromPublicId("room", roomId) ?? "");
  return session;
}

const post = (app: App, session: Headers, roomId: string, eventId: string, text: string) =>
  app.request(`/rooms/${roomId}/messages`, {
    method: "POST",
    headers: json(session),
    body: JSON.stringify({ eventId, text }),
  });

const readLog = async (app: App, session: Headers, roomId: string, query = "") =>
  expectJson(await app.request(`/rooms/${roomId}/events${query}`, { headers: session }), 200, RoomEventsResponse);

const textsOf = (page: RoomEventsResponse) =>
  page.events.map((event) => [event.seq, "text" in event.payload ? event.payload.text : event.type]);

// fails if: two members of the same Room read different messages or a different order
it("two members of the same Room read the same messages in the same order, with each author", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session: adaSession, workspace, room } = await acmeRoom(app, deps);
  const beaSession = await beaIn(deps, workspace.id, room.id, true);

  const first = await expectJson(await post(app, adaSession, room.id, eventIdOf(1), "  Hi Bea  "), 201, RoomEvent);
  await expectJson(await post(app, beaSession, room.id, eventIdOf(2), "Hi Ada"), 201, RoomEvent);
  await expectJson(await post(app, adaSession, room.id, eventIdOf(3), "Shall we start?"), 201, RoomEvent);

  expect(first).toEqual({
    seq: 1,
    eventId: eventIdOf(1),
    type: "message.posted",
    author: { type: "user", id: expect.stringMatching(/^user_/) },
    payload: { text: "Hi Bea" },
    createdAt: "2026-01-01T00:00:00.000Z",
  });
  const seenByAda = await readLog(app, adaSession, room.id);
  const seenByBea = await readLog(app, beaSession, room.id);
  expect(textsOf(seenByAda)).toEqual([
    [1, "Hi Bea"],
    [2, "Hi Ada"],
    [3, "Shall we start?"],
  ]);
  expect(seenByBea).toEqual(seenByAda);
  expect(seenByAda.lastSeq).toBe(3);
  const authors = seenByAda.events.map((event) => "id" in event.author && event.author.id);
  expect(authors[0]).toBe(authors[2]);
  expect(authors[1]).not.toBe(authors[0]);
});

// fails if: simultaneous posts through the API get a repeated seq or leave a gap
it("50 simultaneous posts to the same Room get seq 1 to 50", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, room } = await acmeRoom(app, deps);

  const responses = await Promise.all(
    Array.from({ length: 50 }, (_, n) => post(app, session, room.id, eventIdOf(n), `message ${n}`)),
  );

  expect(responses.map((res) => res.status)).toEqual(Array(50).fill(201));
  const log = await readLog(app, session, room.id, "?limit=200");
  expect(log.events.map((event) => event.seq)).toEqual(Array.from({ length: 50 }, (_, n) => n + 1));
  expect(log.lastSeq).toBe(50);
});

// fails if: a retry with the same event_id creates a second message or gets another seq
it("posting again with the same event_id answers 200 with the same seq and does not create a second message", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, room } = await acmeRoom(app, deps);

  const first = await expectJson(await post(app, session, room.id, eventIdOf(1), "Hello"), 201, RoomEvent);
  const retry = await expectJson(await post(app, session, room.id, eventIdOf(1), "Hello"), 200, RoomEvent);

  expect(retry).toEqual(first);
  expect(textsOf(await readLog(app, session, room.id))).toEqual([[1, "Hello"]]);
});

// fails if: posting with the event_id of another person's message answers with that message (#162)
it("posting with the event_id of another person's message is a 409 without the message, and writes nothing", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, workspace, room } = await acmeRoom(app, deps);
  const beaSession = await beaIn(deps, workspace.id, room.id, true);
  await expectJson(await post(app, session, room.id, eventIdOf(1), "Launch on Monday"), 201, RoomEvent);

  const res = await post(app, beaSession, room.id, eventIdOf(1), "Launch on Monday");

  const body = await res.text();
  expect(body).not.toContain("Launch on Monday");
  expect(res.status).toBe(409);
  expect(Problem.parse(JSON.parse(body)).code).toBe("event_id_conflict");
  expect(textsOf(await readLog(app, session, room.id))).toEqual([[1, "Launch on Monday"]]);
});

// fails if: a person takes an event id of the space the system derives from a run, and blocks that run's step for good
// (ADR-0040; review of #235, where the Try again that followed answered 500)
it("posting with a version 8 event_id, the system's own, is a 409 and writes nothing", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, room } = await acmeRoom(app, deps);

  const res = await post(app, session, room.id, "81ae5ced-34af-8eb5-bade-ce80157b23d2", "mine");

  expect(res.status).toBe(409);
  expect(Problem.parse(await res.json()).code).toBe("event_id_conflict");
  expect(textsOf(await readLog(app, session, room.id))).toEqual([]);
});

// fails if: the pages by after and before miss, repeat or reorder events, or order seq as text ("10" before "9")
it("after, before and limit page through the log in ascending seq", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, room } = await acmeRoom(app, deps);
  for (let n = 1; n <= 12; n += 1) await post(app, session, room.id, eventIdOf(n), `m${n}`);

  const seqs = async (query: string) => {
    const page = await readLog(app, session, room.id, query);
    expect(page.lastSeq).toBe(12);
    return page.events.map((event) => event.seq);
  };

  expect(await seqs("?after=9")).toEqual([10, 11, 12]);
  expect(await seqs("?after=12")).toEqual([]);
  expect(await seqs("?after=0&limit=3")).toEqual([1, 2, 3]);
  expect(await seqs("?limit=3")).toEqual([10, 11, 12]);
  expect(await seqs("?before=10&limit=3")).toEqual([7, 8, 9]);
  expect(await seqs("?before=3&limit=5")).toEqual([1, 2]);
  expect(await seqs("")).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
});

// fails if: the reads of a message's link (#1233) leave a hole or repeat an event between the message and the end
it("a message's link reads the page up to its seq and then after it, to the end, each event once", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, room } = await acmeRoom(app, deps);
  for (let n = 1; n <= 12; n += 1) await post(app, session, room.id, eventIdOf(n), `m${n}`);
  const seqs = async (query: string) => (await readLog(app, session, room.id, query)).events.map((event) => event.seq);

  const upTo = await seqs("?before=5&limit=3");
  const after = [...(await seqs("?after=4&limit=5")), ...(await seqs("?after=9&limit=5"))];

  expect([...upTo, ...after]).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
});

// fails if: the reads of a message's link (#1233) tell someone outside the Room, or outside the workspace, its log
it("a message's link reads 404 for a person of the workspace outside the Room and for a person of another workspace", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, workspace, room } = await acmeRoom(app, deps);
  await post(app, session, room.id, eventIdOf(1), "m1");
  const outsider = await beaIn(deps, workspace.id, room.id, false);
  const globex = await owner(app, deps, carl, "Globex");

  for (const reader of [outsider, globex.session]) {
    for (const query of ["?before=2", "?after=1", "?after=0&limit=1"]) {
      const res = await app.request(`/rooms/${room.id}/events${query}`, { headers: reader });
      expect((await expectJson(res, 404, Problem)).code).toBe("not_found");
    }
  }
});

// fails if: the page parameters accept values outside the contract
it.each(["?limit=0", "?limit=201", "?after=-1", "?after=x", "?since=3"])(
  "the query %s is refused with 400",
  async (query) => {
    const deps = makeTestDeps();
    const app = createApp(deps);
    const { session, room } = await acmeRoom(app, deps);

    const res = await app.request(`/rooms/${room.id}/events${query}`, { headers: session });

    expect((await expectJson(res, 400, Problem)).code).toBe("validation_failed");
  },
);

// fails if: a person of the workspace who is not in the Room posts or reads, or learns that the Room exists
it("a person of the workspace who is not a member gets 404 when posting and when reading, and nothing is written", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, workspace, room } = await acmeRoom(app, deps);
  const outsider = await beaIn(deps, workspace.id, room.id, false);

  const posted = await post(app, outsider, room.id, eventIdOf(1), "Let me in");
  const read = await app.request(`/rooms/${room.id}/events`, { headers: outsider });

  expect((await expectJson(posted, 404, Problem)).code).toBe("not_found");
  expect((await expectJson(read, 404, Problem)).code).toBe("not_found");
  expect(await readLog(app, session, room.id)).toEqual({ events: [], lastSeq: 0 });
});

// fails if: a person of another workspace posts to or reads a Room by its id
it("a person of another workspace gets 404 when posting and when reading, the same as for a Room that does not exist", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, room } = await acmeRoom(app, deps);
  const globex = await owner(app, deps, carl, "Globex");
  const missing = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4";

  const posted = await post(app, globex.session, room.id, eventIdOf(1), "Hello");
  const read = await app.request(`/rooms/${room.id}/events`, { headers: globex.session });
  const postedMissing = await post(app, session, missing, eventIdOf(2), "Hello");
  const readMissing = await app.request(`/rooms/${missing}/events`, { headers: session });

  for (const res of [posted, read, postedMissing, readMissing]) {
    expect((await expectJson(res, 404, Problem)).code).toBe("not_found");
  }
  expect(await readLog(app, session, room.id)).toEqual({ events: [], lastSeq: 0 });
});

// fails if: an empty, blank or too long message is written, or the refusal does not say what to fix
it.each([
  { name: "empty", text: "", detail: "text: Write a message before sending it." },
  { name: "only spaces", text: "  \n\t ", detail: "text: Write a message before sending it." },
  { name: "20,001 characters", text: "x".repeat(20_001), detail: "text: Use at most 20,000 characters in a message." },
])("a message that is $name is refused with a clear message, and nothing is written", async ({ text, detail }) => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, room } = await acmeRoom(app, deps);

  const problem = await expectJson(await post(app, session, room.id, eventIdOf(1), text), 400, Problem);

  expect(problem.code).toBe("validation_failed");
  expect(problem.detail).toBe(detail);
  expect(await readLog(app, session, room.id)).toEqual({ events: [], lastSeq: 0 });
});

// fails if: the limit refuses a message of exactly 20,000 characters
it("a message of 20,000 characters is accepted", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, room } = await acmeRoom(app, deps);

  const event = await expectJson(await post(app, session, room.id, eventIdOf(1), "x".repeat(20_000)), 201, RoomEvent);

  expect("text" in event.payload ? event.payload.text : event.type).toHaveLength(20_000);
});

// fails if: the event id is not checked at the edge and reaches the database as any string
it("an event_id that is not a UUID is refused with 400", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, room } = await acmeRoom(app, deps);

  const res = await post(app, session, room.id, "evt-1", "Hello");

  expect((await expectJson(res, 400, Problem)).code).toBe("validation_failed");
});
