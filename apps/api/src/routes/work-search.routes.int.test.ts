import {
  fromPublicId,
  MeResponse,
  Problem,
  RoomCreatedResponse,
  WorkSearchResponse,
  WorkspaceResponse,
} from "@agora/contracts";
import { joinWorkspace, makeTestDeps, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #651: GET /rooms/search, the search of Work, limited to the person's workspace and to the Rooms they read.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const zed = { subject: "google-zed", email: "zed@globex.test", name: "Zed" };

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;

const json = (session: Headers) => ({ ...Object.fromEntries(session), "content-type": "application/json" });
let counter = 0;
const nextEventId = () => {
  counter += 1;
  return `0199e5c2-7f3a-7b4c-8d5e-${counter.toString().padStart(12, "0")}`;
};

async function owner(app: App, deps: TestDeps, account: typeof ada, workspaceName: string) {
  const session = await signIn(deps, "google", account);
  const res = await app.request("/workspaces", {
    method: "POST",
    headers: json(session),
    body: JSON.stringify({ name: workspaceName }),
  });
  const workspace = await expectJson(res, 201, WorkspaceResponse);
  return { session, workspace };
}

async function createRoom(app: App, session: Headers, name: string) {
  const res = await app.request("/rooms", { method: "POST", headers: json(session), body: JSON.stringify({ name }) });
  return (await expectJson(res, 201, RoomCreatedResponse)).id;
}

async function post(app: App, session: Headers, roomId: string, text: string) {
  const res = await app.request(`/rooms/${roomId}/messages`, {
    method: "POST",
    headers: json(session),
    body: JSON.stringify({ eventId: nextEventId(), text }),
  });
  expect(res.status).toBe(201);
}

const search = (app: App, session: Headers, q: string) =>
  app.request(`/rooms/search?q=${encodeURIComponent(q)}`, { headers: session });

/** What the search answers, by name: the Rooms and each message as "Room · author: snippet". */
async function found(app: App, session: Headers, q: string) {
  const body = await expectJson(await search(app, session, q), 200, WorkSearchResponse);
  return {
    rooms: body.rooms.map((room) => room.name),
    messages: body.messages.map((message) => `${message.roomName} · ${message.author.name}: ${message.snippet}`),
  };
}

// fails if: the route answers a Room or a message of a Room the person is not in, or of another workspace, or logs
// what was searched or what was found
it("answers only what the person reads in their workspace, and logs neither the query nor the messages", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await owner(app, deps, ada, "Acme");
  const roomId = await createRoom(app, acme.session, "Product launch");
  await post(app, acme.session, roomId, "The launch pineapple is on Friday");
  const beaSession = await signIn(deps, "google", bea);
  await joinWorkspace(deps, beaSession, fromPublicId("workspace", acme.workspace.id) ?? "", "member");
  const globex = await owner(app, deps, zed, "Globex");
  await post(app, globex.session, await createRoom(app, globex.session, "Pineapple launch"), "Globex pineapple plan");

  expect(await found(app, acme.session, "pineapple")).toEqual({
    rooms: [],
    messages: ["Product launch · Ada: The launch pineapple is on Friday"],
  });
  const res = await search(app, acme.session, "pineapple");
  const body = await expectJson(res, 200, WorkSearchResponse);
  expect(body.messages[0]?.roomId).toBe(roomId);
  expect(body.messages[0]?.author.id).toBe(
    (await expectJson(await app.request("/me", { headers: acme.session }), 200, MeResponse)).user.id,
  );
  expect(await found(app, beaSession, "pineapple")).toEqual({ rooms: [], messages: [] });
  expect(await found(app, globex.session, "pineapple")).toEqual({
    rooms: ["Pineapple launch"],
    messages: ["Pineapple launch · Zed: Globex pineapple plan"],
  });

  const logged = JSON.stringify(deps.logger.lines);
  expect(logged).not.toContain("pineapple");
});

// fails if: an archived Room, or a message of it, is not found, or comes without its archive, or a Room that is not
// archived says it is (#711)
it("finds an archived Room and its messages, each saying it is archived", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await owner(app, deps, ada, "Acme");
  const old = await createRoom(app, acme.session, "Old mango");
  const live = await createRoom(app, acme.session, "New mango");
  await post(app, acme.session, old, "The mango plan, from before");
  await post(app, acme.session, live, "The mango plan, today");
  const archived = await app.request(`/rooms/${old}/archive`, {
    method: "POST",
    headers: json(acme.session),
    body: JSON.stringify({ eventId: nextEventId() }),
  });
  expect(archived.status).toBe(201);

  const body = await expectJson(await search(app, acme.session, "mango"), 200, WorkSearchResponse);

  expect(body.rooms.map((room) => [room.name, room.archived])).toEqual([
    ["New mango", false],
    ["Old mango", true],
  ]);
  // The test clock writes both messages at the same time: their order is not what this checks.
  expect(body.messages.map((message) => [message.roomName, message.roomArchived]).sort()).toEqual([
    ["New mango", false],
    ["Old mango", true],
  ]);
});

// fails if: the route answers without a session or takes a query too short to mean anything
it("asks for a session and for at least 2 characters", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await owner(app, deps, ada, "Acme");

  const anonymous = await app.request("/rooms/search?q=launch");
  expect(anonymous.status).toBe(401);
  const short = await search(app, acme.session, " l ");
  const problem = await expectJson(short, 400, Problem);
  expect(problem.code).toBe("validation_failed");
  expect(problem.detail).toBe("q: Type at least 2 characters.");
});
