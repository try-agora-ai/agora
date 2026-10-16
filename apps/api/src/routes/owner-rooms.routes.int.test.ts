import {
  AccessLogResponse,
  AllRoomsResponse,
  fromPublicId,
  MeResponse,
  Problem,
  RoomCreatedResponse,
  RoomEvent,
  RoomEventsResponse,
  RoomListResponse,
  RoomResponse,
  WorkspaceResponse,
} from "@agora/contracts";
import { joinWorkspace, makeTestDeps, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const olga = { subject: "google-olga", email: "olga@acme.test", name: "Olga" };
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

async function userIdOf(app: App, session: Headers): Promise<string> {
  return (await expectJson(await app.request("/me", { headers: session }), 200, MeResponse)).user.id;
}

async function owner(app: App, deps: TestDeps, account: typeof ada, workspaceName: string) {
  const session = await signIn(deps, "google", account);
  const res = await app.request("/workspaces", {
    method: "POST",
    headers: json(session),
    body: JSON.stringify({ name: workspaceName }),
  });
  const workspace = await expectJson(res, 201, WorkspaceResponse);
  return { session, workspace, userId: await userIdOf(app, session) };
}

async function personIn(app: App, deps: TestDeps, account: typeof ada, workspaceId: string, role: "owner" | "member") {
  const session = await signIn(deps, "google", account);
  await joinWorkspace(deps, session, fromPublicId("workspace", workspaceId) ?? "", role);
  return { session, userId: await userIdOf(app, session) };
}

async function createRoom(app: App, session: Headers, name: string) {
  const res = await app.request("/rooms", { method: "POST", headers: json(session), body: JSON.stringify({ name }) });
  return (await expectJson(res, 201, RoomCreatedResponse)).id;
}

/** Ada's Room in Acme; Olga is another Owner of Acme and Bea a member, neither in the Room; Zed owns Globex. */
async function scenario(app: App, deps: TestDeps) {
  const acme = await owner(app, deps, ada, "Acme");
  const roomId = await createRoom(app, acme.session, "Product launch");
  return {
    ada: acme,
    olga: await personIn(app, deps, olga, acme.workspace.id, "owner"),
    bea: await personIn(app, deps, bea, acme.workspace.id, "member"),
    zed: await owner(app, deps, zed, "Globex"),
    roomId,
  };
}

const post = (app: App, session: Headers, roomId: string, text: string) =>
  app.request(`/rooms/${roomId}/messages`, {
    method: "POST",
    headers: json(session),
    body: JSON.stringify({ eventId: nextEventId(), text }),
  });
const join = (app: App, session: Headers, roomId: string) =>
  app.request(`/rooms/${roomId}/join`, {
    method: "POST",
    headers: json(session),
    body: JSON.stringify({ eventId: nextEventId() }),
  });
const leave = (app: App, session: Headers, roomId: string, userId: string) =>
  app.request(`/rooms/${roomId}/members/${userId}`, {
    method: "DELETE",
    headers: json(session),
    body: JSON.stringify({ eventId: nextEventId() }),
  });

async function accessLog(app: App, session: Headers, query = "") {
  const res = await app.request(`/rooms/access-log${query}`, { headers: session });
  const body = await expectJson(res, 200, AccessLogResponse);
  return body.entries.map((entry) => `${entry.ownerName} opened ${entry.roomName}`);
}

// fails if: an Owner reading a Room through the API is refused, appears among the members, or the opening is not recorded
it("an Owner opens a Room they are not in, reads its history and is not among its members; the opening is recorded", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada, olga, roomId } = await scenario(app, deps);
  expect((await post(app, ada.session, roomId, "Launch is on Friday")).status).toBe(201);

  const room = await expectJson(await app.request(`/rooms/${roomId}`, { headers: olga.session }), 200, RoomResponse);
  const page = await expectJson(
    await app.request(`/rooms/${roomId}/events`, { headers: olga.session }),
    200,
    RoomEventsResponse,
  );

  expect(room.members.map((member) => `${member.name}:${member.role}`)).toEqual(["Ada:admin"]);
  expect(page.events.map((event) => event.type === "message.posted" && event.payload.text)).toEqual([
    "Launch is on Friday",
  ]);
  expect(await accessLog(app, olga.session)).toEqual(["Olga opened Product launch"]);
});

// fails if: the Room the Owner reads shows up in their list of Work
it("the Work list of an Owner keeps only the Rooms they are in, even after reading another", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { olga, roomId } = await scenario(app, deps);
  await createRoom(app, olga.session, "Olga's notes");
  await app.request(`/rooms/${roomId}`, { headers: olga.session });

  const list = await expectJson(await app.request("/rooms", { headers: olga.session }), 200, RoomListResponse);

  expect(list.rooms.map((room) => room.name)).toEqual(["Olga's notes"]);
});

// fails if: an Owner writes in a Room they only read, or the refusal is a 404 that hides a Room they see
it("an Owner who is not in the Room is refused a message with 403", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada, olga, roomId } = await scenario(app, deps);

  const res = await post(app, olga.session, roomId, "hello");

  const problem = await expectJson(res, 403, Problem);
  expect(problem.code).toBe("forbidden");
  const page = await expectJson(
    await app.request(`/rooms/${roomId}/events`, { headers: ada.session }),
    200,
    RoomEventsResponse,
  );
  expect(page.events).toEqual([]);
});

// fails if: a member of the workspace reads a Room they are not in, or the answer differs from a Room that does not exist
it("a member of the workspace gets 404 for a Room they are not in, the same as for one that does not exist", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { bea, zed, roomId } = await scenario(app, deps);

  const responses = await Promise.all([
    app.request(`/rooms/${roomId}`, { headers: bea.session }),
    app.request(`/rooms/${roomId}/events`, { headers: bea.session }),
    app.request("/rooms/room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4", { headers: bea.session }),
    app.request(`/rooms/${roomId}`, { headers: zed.session }),
  ]);

  expect(responses.map((res) => res.status)).toEqual([404, 404, 404, 404]);
  for (const res of responses) expect((await expectJson(res, 404, Problem)).code).toBe("not_found");
});

// fails if: "Join Room" is not recorded as the Owner's own member.added, or after it the Owner cannot write or is not a
// member, or their openings are still recorded
it("an Owner joins: member.added by themself, then writes and is a Member, with no more openings recorded", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { olga, roomId } = await scenario(app, deps);
  await app.request(`/rooms/${roomId}`, { headers: olga.session });

  const joined = await expectJson(await join(app, olga.session, roomId), 201, RoomEvent);
  const posted = await post(app, olga.session, roomId, "Joining in");
  const room = await expectJson(await app.request(`/rooms/${roomId}`, { headers: olga.session }), 200, RoomResponse);
  const list = await expectJson(await app.request("/rooms", { headers: olga.session }), 200, RoomListResponse);

  expect(joined.type === "member.added" && [joined.author.id, joined.payload.userId, joined.payload.name]).toEqual([
    olga.userId,
    olga.userId,
    "Olga",
  ]);
  expect(posted.status).toBe(201);
  // The test clock gives every member the same time, so the order of the list is not part of this test.
  expect(room.members.map((member) => `${member.name}:${member.role}`).sort()).toEqual(["Ada:admin", "Olga:member"]);
  expect(list.rooms.map((listed) => listed.name)).toEqual(["Product launch"]);
  expect(await accessLog(app, olga.session)).toEqual(["Olga opened Product launch"]);
});

// fails if: a member of the workspace adds themself to a Room
it("a member of the workspace cannot join a Room on their own: 404 outside it, 403 inside", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { bea, roomId } = await scenario(app, deps);
  const beasRoom = await createRoom(app, bea.session, "Bea's Room");

  const outside = await join(app, bea.session, roomId);
  const inside = await join(app, bea.session, beasRoom);

  expect((await expectJson(outside, 404, Problem)).code).toBe("not_found");
  expect((await expectJson(inside, 403, Problem)).code).toBe("forbidden");
});

// fails if: an Owner who left keeps writing, stops reading, or their openings are no longer recorded
it("an Owner who joined and left reads again without writing, and the openings are recorded again", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { olga, roomId } = await scenario(app, deps);
  expect((await join(app, olga.session, roomId)).status).toBe(201);

  expect((await leave(app, olga.session, roomId, olga.userId)).status).toBe(201);
  const reading = await app.request(`/rooms/${roomId}`, { headers: olga.session });
  const posted = await post(app, olga.session, roomId, "Still here?");

  expect([reading.status, posted.status]).toEqual([200, 403]);
  expect(await accessLog(app, olga.session)).toEqual(["Olga opened Product launch"]);
});

// fails if: All rooms leaves out a Room the Owner is not in, or is shown to anyone else
it("All rooms lists every Room of the workspace for an Owner and is refused to a member with 403", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada, olga, bea } = await scenario(app, deps);
  await createRoom(app, bea.session, "Hiring");

  const all = await expectJson(await app.request("/rooms/all", { headers: olga.session }), 200, AllRoomsResponse);
  const refused = await app.request("/rooms/all", { headers: bea.session });

  // The test clock gives the Rooms one time, so the order is left to the domain test, whose clock moves.
  expect(
    all.rooms
      .map(
        (room) =>
          `${room.name} | ${room.admins.map((admin) => admin.name).join(", ")} | ${room.memberCount} | ${room.isMember}`,
      )
      .sort(),
  ).toEqual(["General | Ada | 1 | false", "Hiring | Bea | 1 | false", "Product launch | Ada | 1 | false"]);
  expect((await expectJson(refused, 403, Problem)).code).toBe("forbidden");
  const adas = await expectJson(await app.request("/rooms/all", { headers: ada.session }), 200, AllRoomsResponse);
  expect(adas.rooms.map((room) => `${room.name} | ${room.isMember}`).sort()).toEqual([
    "General | true",
    "Hiring | false",
    "Product launch | true",
  ]);
});

// fails if: the Access log is shown to someone who is not an Owner, its filters let other entries through, or the
// Owners it offers to filter by are only those of the entries shown
it("the Access log is refused to a member with 403 and filters by Room and by Owner for an Owner", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada, olga, bea, roomId } = await scenario(app, deps);
  const hiring = await createRoom(app, bea.session, "Hiring");
  await app.request(`/rooms/${roomId}`, { headers: olga.session });
  await app.request(`/rooms/${hiring}`, { headers: ada.session });

  const refused = await app.request("/rooms/access-log", { headers: bea.session });

  expect((await expectJson(refused, 403, Problem)).code).toBe("forbidden");
  expect(await accessLog(app, ada.session, `?roomId=${hiring}`)).toEqual(["Ada opened Hiring"]);
  expect(await accessLog(app, ada.session, `?userId=${olga.userId}`)).toEqual(["Olga opened Product launch"]);
  const filtered = await app.request(`/rooms/access-log?roomId=${hiring}`, { headers: ada.session });
  expect((await expectJson(filtered, 200, AccessLogResponse)).owners).toEqual([
    { userId: ada.userId, name: "Ada" },
    { userId: olga.userId, name: "Olga" },
  ]);
});

// fails if: losing the Owner role leaves the reading open
it("an Owner demoted to member gets 404 for the Room they were reading", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada, olga, roomId } = await scenario(app, deps);
  expect((await app.request(`/rooms/${roomId}`, { headers: olga.session })).status).toBe(200);

  const demoted = await app.request(`/members/${olga.userId}/role`, {
    method: "PUT",
    headers: json(ada.session),
    body: JSON.stringify({ role: "member" }),
  });
  expect(demoted.status).toBe(200);

  expect((await app.request(`/rooms/${roomId}`, { headers: olga.session })).status).toBe(404);
});
