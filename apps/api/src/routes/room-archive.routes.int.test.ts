import {
  AgentResponse,
  AllRoomsResponse,
  fromPublicId,
  MeResponse,
  Problem,
  RoomCreatedResponse,
  RoomEvent,
  RoomEventsResponse,
  RoomListResponse,
  RoomResponse,
  toPublicId,
  WorkspaceResponse,
} from "@agora/contracts";
import { changeRunState, createCollection, endRunWithoutReply } from "@agora/domain";
import {
  askApproval,
  type FakeLinearMcpServer,
  giveAtlasTools,
  joinRoom,
  joinWorkspace,
  linearTool,
  makeTestDeps,
  signIn,
  startFakeLinearMcpServer,
  toolServerFor,
} from "@agora/domain/testing";
import { afterEach, expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #439 (epic #437): an active admin of the Room, or an Owner, archives it; archived, it is read-only until an active
// admin restores it. Nothing of it is deleted (ADR-0029).

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const cal = { subject: "google-cal", email: "cal@acme.test", name: "Cal" };
const olga = { subject: "google-olga", email: "olga@acme.test", name: "Olga" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };
const TOKEN = "lin_api_dedicated-account";

type App = ReturnType<typeof createApp>;

let linear: FakeLinearMcpServer | undefined;
afterEach(async () => {
  await linear?.close();
  linear = undefined;
});

const json = (session: Headers) => ({ ...Object.fromEntries(session), "content-type": "application/json" });
let counter = 0;
const nextEventId = () => {
  counter += 1;
  return `0199e5c2-7f3a-7b4c-8d5e-${counter.toString().padStart(12, "0")}`;
};
const post = (app: App, session: Headers, path: string, body: object) =>
  app.request(path, { method: "POST", headers: json(session), body: JSON.stringify(body) });
const archive = (app: App, session: Headers, roomId: string) =>
  post(app, session, `/rooms/${roomId}/archive`, { eventId: nextEventId() });
const restore = (app: App, session: Headers, roomId: string) =>
  post(app, session, `/rooms/${roomId}/restore`, { eventId: nextEventId() });
const mentioning = (agentId: string) => ({
  eventId: nextEventId(),
  text: "@Atlas sum it up",
  mentions: [{ type: "agent", id: agentId }],
  mentionSpans: [{ start: 0, end: 6, type: "agent", id: agentId }],
});

/**
 * Ada's Room "Launch" in Acme, with Atlas given the Linear Tool and a run of it waiting for an approval; Bea a member
 * of the Room; Cal of the workspace only; Olga an Owner who is not in the Room; Bob of another workspace.
 */
async function scenario() {
  linear = await startFakeLinearMcpServer(TOKEN);
  const deps = makeTestDeps({ toolServer: toolServerFor(linear) });
  const app = createApp(deps);
  const session = await signIn(deps, "google", ada);
  const workspace = await expectJson(await post(app, session, "/workspaces", { name: "Acme" }), 201, WorkspaceResponse);
  const me = await expectJson(await app.request("/me", { headers: session }), 200, MeResponse);
  const workspaceId = fromPublicId("workspace", workspace.id) ?? "";
  const owner = { userId: fromPublicId("user", me.user.id) ?? "", workspaceId, role: "owner" as const };
  const roomId = (await expectJson(await post(app, session, "/rooms", { name: "Launch" }), 201, RoomCreatedResponse))
    .id;
  const atlas = await expectJson(
    await post(app, session, "/agents", {
      name: "Atlas",
      description: "",
      instructions: "Be brief.",
      model: "test-small",
    }),
    201,
    AgentResponse,
  );
  const iris = await expectJson(
    await post(app, session, "/agents", {
      name: "Iris",
      description: "",
      instructions: "Be kind.",
      model: "test-small",
    }),
    201,
    AgentResponse,
  );
  expect(
    (await post(app, session, `/rooms/${roomId}/agents`, { eventId: nextEventId(), agentId: atlas.id })).status,
  ).toBe(201);
  const agentId = fromPublicId("agent", atlas.id) ?? "";
  const toolId = await linearTool(deps, owner, linear, { token: TOKEN });
  await giveAtlasTools(deps, owner, agentId, [toolId]);
  const message = await post(app, session, `/rooms/${roomId}/messages`, { eventId: nextEventId(), text: "file it" });
  const { seq: triggerSeq } = await expectJson(message, 201, RoomEvent);
  const asked = await askApproval(deps, owner, {
    roomId: fromPublicId("room", roomId) ?? "",
    agentId,
    triggerSeq,
    toolId,
    args: { title: "Checkout fails on Safari", team: "ENG" },
  });
  // A run of Atlas that failed, whose line offers Try again.
  expect((await post(app, session, `/rooms/${roomId}/messages`, mentioning(atlas.id))).status).toBe(201);
  const failed = deps.runLauncher.launched.at(-1);
  if (!failed) throw new Error("no run was launched");
  const runAuth = { userId: failed.requestedBy, workspaceId: failed.workspaceId, role: failed.role };
  await changeRunState(deps, runAuth, { runId: failed.runId, status: "working" });
  await endRunWithoutReply(deps, runAuth, { runId: failed.runId, outcome: "model_refused" });
  const person = async (account: typeof bea, role: "member" | "owner") => {
    const headers = await signIn(deps, "google", account);
    await joinWorkspace(deps, headers, workspaceId, role);
    const self = await expectJson(await app.request("/me", { headers }), 200, MeResponse);
    return { session: headers, userId: self.user.id };
  };
  const beaPerson = await person(bea, "member");
  await joinRoom(deps, beaPerson.session, fromPublicId("room", roomId) ?? "");
  const calPerson = await person(cal, "member");
  const olgaPerson = await person(olga, "owner");
  const bobSession = await signIn(deps, "google", bob);
  await post(app, bobSession, "/workspaces", { name: "Globex" });
  // A Collection of the workspace not linked to the Room, for the Room to refuse.
  const dataSourceId = deps.libraryIndex.addDataSource(workspaceId, { name: "Engineering wiki", kind: "notion" });
  const collection = await createCollection(deps, owner, { name: "Engineering", items: [{ dataSourceId }] });
  if (!collection.ok) throw new Error(collection.error.code);
  return {
    deps,
    askedRunId: toPublicId("run", asked.runId),
    collectionId: toPublicId("collection", collection.value.id),
    app,
    session,
    roomId,
    workspaceId,
    atlasId: atlas.id,
    irisId: iris.id,
    bea: beaPerson,
    cal: calPerson,
    olga: olgaPerson,
    bobSession,
    approvalPath: `/rooms/${roomId}/approvals/${toPublicId("approval", asked.approvalId)}/decision`,
    retryPath: `/rooms/${roomId}/runs/${toPublicId("run", failed.runId)}/retry`,
    owner,
  };
}

const roomsOf = async (app: App, session: Headers, query = "") =>
  (await expectJson(await app.request(`/rooms${query}`, { headers: session }), 200, RoomListResponse)).rooms.map(
    (room) => room.name,
  );

// fails if: someone other than an active admin of the Room or an Owner archives it, a member is not told they may not,
// or a person of another workspace learns the Room exists (#439)
it("the active admin and an Owner outside the Room archive it; a member gets 403 and another workspace 404", async () => {
  const { app, session, roomId, bea, olga, bobSession } = await scenario();

  const byMember = await archive(app, bea.session, roomId);
  const byOutsider = await archive(app, bobSession, roomId);
  const byAdmin = await archive(app, session, roomId);
  const again = await archive(app, olga.session, roomId);

  expect((await expectJson(byMember, 403, Problem)).code).toBe("forbidden");
  expect((await expectJson(byOutsider, 404, Problem)).code).toBe("not_found");
  expect(await expectJson(byAdmin, 201, RoomEvent)).toMatchObject({
    type: "room.archived",
    author: { type: "user" },
    payload: {},
  });
  // Archived already: an Owner outside the Room may archive, and is told it is.
  expect((await expectJson(again, 409, Problem)).code).toBe("room_archived");
});

// fails if: an Owner who is not a member of the Room cannot archive it from All rooms, or All rooms does not say it is
it("an Owner who is not in the Room archives it, and All rooms says it is archived", async () => {
  const { app, session, roomId, olga } = await scenario();

  const archived = await archive(app, olga.session, roomId);

  expect(await expectJson(archived, 201, RoomEvent)).toMatchObject({
    type: "room.archived",
    author: { type: "user", id: olga.userId },
  });
  const all = await expectJson(await app.request("/rooms/all", { headers: session }), 200, AllRoomsResponse);
  // #711: and which one is the General, which is never archived.
  expect(all.rooms.map((room) => ({ name: room.name, archived: room.archived, isDefault: room.isDefault }))).toEqual(
    expect.arrayContaining([
      { name: "Launch", archived: true, isDefault: false },
      { name: "General", archived: false, isDefault: true },
    ]),
  );
});

// fails if: the default Room can be archived, by its admin or by an Owner (decision 4 of epic #437)
// fails if: the archive leaves the run waiting for a decision to go on, does not tell it to stop, or does not say in
// its line how many runs and approvals it cancelled (#440)
it("archiving stops the run waiting for a decision, and the line says one run and one approval were cancelled", async () => {
  const s = await scenario();

  const archived = await archive(s.app, s.session, s.roomId);

  expect(await expectJson(archived, 201, RoomEvent)).toMatchObject({
    type: "room.archived",
    payload: { cancelled: { runs: 1, approvals: 1 } },
  });
  expect(s.deps.runLauncher.stops.map((runId) => toPublicId("run", runId))).toEqual([s.askedRunId]);
});

it("archiving the General is refused", async () => {
  const { app, session } = await scenario();
  const rooms = await expectJson(await app.request("/rooms", { headers: session }), 200, RoomListResponse);
  const general = rooms.rooms.find((room) => room.name === "General");
  if (!general) throw new Error("no General");

  const refused = await archive(app, session, general.id);

  expect((await expectJson(refused, 409, Problem)).code).toBe("default_room_not_archivable");
  expect(await roomsOf(app, session)).toContain("General");
});

// fails if: an archived Room accepts any of the writes the issue lists, says so with another code, or stops being read
it("an archived Room refuses every write with room_archived, and is still read", async () => {
  const s = await scenario();
  const { app, session, roomId } = s;
  expect((await archive(app, session, roomId)).status).toBe(201);

  const writes: Array<[string, Response | Promise<Response>]> = [
    ["message", post(app, s.bea.session, `/rooms/${roomId}/messages`, { eventId: nextEventId(), text: "still here?" })],
    ["mention", post(app, s.bea.session, `/rooms/${roomId}/messages`, mentioning(s.atlasId))],
    ["approval", post(app, s.bea.session, s.approvalPath, { eventId: nextEventId(), decision: "approve" })],
    ["join", post(app, s.olga.session, `/rooms/${roomId}/join`, { eventId: nextEventId() })],
    ["member", post(app, session, `/rooms/${roomId}/members`, { eventId: nextEventId(), userId: s.cal.userId })],
    [
      "access request",
      post(app, session, `/rooms/${roomId}/access-requests`, { eventId: nextEventId(), userId: s.cal.userId }),
    ],
    ["agent", post(app, session, `/rooms/${roomId}/agents`, { eventId: nextEventId(), agentId: s.irisId })],
    [
      "Collection",
      post(app, session, `/rooms/${roomId}/collections`, { eventId: nextEventId(), collectionId: s.collectionId }),
    ],
    [
      "rename",
      app.request(`/rooms/${roomId}`, {
        method: "PATCH",
        headers: json(session),
        body: JSON.stringify({ eventId: nextEventId(), name: "Launch 2" }),
      }),
    ],
    ["try again", post(app, session, s.retryPath, {})],
  ];
  const codes: Record<string, unknown> = {};
  for (const [name, request] of writes) {
    const answer = await request;
    codes[name] = `${answer.status} ${Problem.parse(await answer.json()).code}`;
  }

  expect(codes).toEqual(Object.fromEntries(writes.map(([name]) => [name, "409 room_archived"])));
  const read = await expectJson(
    await app.request(`/rooms/${roomId}/events`, { headers: s.bea.session }),
    200,
    RoomEventsResponse,
  );
  expect(read.events.at(-1)?.type).toBe("room.archived");
  expect(
    await expectJson(await app.request(`/rooms/${roomId}`, { headers: s.bea.session }), 200, RoomResponse),
  ).toMatchObject({
    name: "Launch",
    archived: true,
  });
});

// fails if: an archived Room lets its people, roles, agents or Collections change, or keeps a member from leaving it
// (#711)
it("an archived Room refuses managing its people, agents and Collections, and a member still leaves it", async () => {
  const s = await scenario();
  const { app, session, roomId } = s;
  expect((await archive(app, session, roomId)).status).toBe(201);
  const send = (who: Headers, method: "DELETE" | "PATCH", path: string, body: object = {}) =>
    app.request(path, { method, headers: json(who), body: JSON.stringify({ eventId: nextEventId(), ...body }) });

  const changes: Array<[string, Response | Promise<Response>]> = [
    ["remove a member", send(session, "DELETE", `/rooms/${roomId}/members/${s.bea.userId}`)],
    ["change a role", send(session, "PATCH", `/rooms/${roomId}/members/${s.bea.userId}`, { role: "admin" })],
    ["remove an agent", send(session, "DELETE", `/rooms/${roomId}/agents/${s.atlasId}`)],
    ["unlink a Collection", send(session, "DELETE", `/rooms/${roomId}/collections/${s.collectionId}`)],
  ];
  const codes: Record<string, unknown> = {};
  for (const [name, request] of changes) {
    const answer = await request;
    codes[name] = `${answer.status} ${Problem.parse(await answer.json()).code}`;
  }

  expect(codes).toEqual(Object.fromEntries(changes.map(([name]) => [name, "409 room_archived"])));
  const left = await send(s.bea.session, "DELETE", `/rooms/${roomId}/members/${s.bea.userId}`);
  expect((await expectJson(left, 201, RoomEvent)).type).toBe("member.removed");
  expect(await roomsOf(app, s.bea.session, "?archived=true")).toEqual([]);
});

// fails if: the archived Room stays in its members' list, is not in their Archived one, or restoring is not the
// admin's alone, or does not open the Room to writing and to the list again (#439)
it("archived, the Room leaves the members' list for Archived; only the admin restores it, and it is open again", async () => {
  const { app, session, roomId, bea, olga } = await scenario();
  expect((await archive(app, session, roomId)).status).toBe(201);

  expect(await roomsOf(app, bea.session)).not.toContain("Launch");
  expect(await roomsOf(app, bea.session, "?archived=true")).toEqual(["Launch"]);
  expect((await expectJson(await restore(app, bea.session, roomId), 403, Problem)).code).toBe("forbidden");
  expect((await expectJson(await restore(app, olga.session, roomId), 403, Problem)).code).toBe("forbidden");

  expect(await expectJson(await restore(app, session, roomId), 201, RoomEvent)).toMatchObject({
    type: "room.restored",
  });

  expect((await expectJson(await restore(app, session, roomId), 409, Problem)).code).toBe("room_not_archived");
  expect(await roomsOf(app, bea.session)).toContain("Launch");
  expect(await roomsOf(app, bea.session, "?archived=true")).toEqual([]);
  const message = await post(app, bea.session, `/rooms/${roomId}/messages`, { eventId: nextEventId(), text: "back" });
  expect(message.status).toBe(201);
});

// fails if: archiving or restoring does not reach the Room's log with who did it, or changes an event written before
it("archiving and restoring enter the log with who did it, and every event before stays as it was", async () => {
  const { app, session, roomId, owner } = await scenario();
  const before = await expectJson(
    await app.request(`/rooms/${roomId}/events`, { headers: session }),
    200,
    RoomEventsResponse,
  );

  await archive(app, session, roomId);
  await restore(app, session, roomId);

  const after = await expectJson(
    await app.request(`/rooms/${roomId}/events`, { headers: session }),
    200,
    RoomEventsResponse,
  );
  expect(after.events.slice(0, before.events.length)).toEqual(before.events);
  const ada_ = toPublicId("user", owner.userId);
  expect(after.events.slice(before.events.length).map((event) => ({ type: event.type, author: event.author }))).toEqual(
    [
      { type: "room.archived", author: { type: "user", id: ada_ } },
      { type: "room.restored", author: { type: "user", id: ada_ } },
    ],
  );
});
