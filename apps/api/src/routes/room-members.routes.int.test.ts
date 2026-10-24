import {
  fromPublicId,
  MeResponse,
  Problem,
  RoomCandidatesResponse,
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
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const cy = { subject: "google-cy", email: "cy@acme.test", name: "Cy" };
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

async function workspaceMember(app: App, deps: TestDeps, account: typeof ada, workspaceId: string) {
  const session = await signIn(deps, "google", account);
  await joinWorkspace(deps, session, fromPublicId("workspace", workspaceId) ?? "", "member");
  return { session, userId: await userIdOf(app, session) };
}

/** Ada's Room in Acme; Bea and Cy are people of Acme outside the Room, Zed is the Owner of Globex. */
async function scenario(app: App, deps: TestDeps) {
  const acme = await owner(app, deps, ada, "Acme");
  const res = await app.request("/rooms", {
    method: "POST",
    headers: json(acme.session),
    body: JSON.stringify({ name: "Product launch" }),
  });
  const room = await expectJson(res, 201, RoomCreatedResponse);
  return {
    ada: acme,
    bea: await workspaceMember(app, deps, bea, acme.workspace.id),
    cy: await workspaceMember(app, deps, cy, acme.workspace.id),
    zed: await owner(app, deps, zed, "Globex"),
    roomId: room.id,
  };
}

const addMember = (app: App, session: Headers, roomId: string, userId: string, eventId = nextEventId()) =>
  app.request(`/rooms/${roomId}/members`, {
    method: "POST",
    headers: json(session),
    body: JSON.stringify({ eventId, userId }),
  });
const changeRole = (app: App, session: Headers, roomId: string, userId: string, role: "admin" | "member") =>
  app.request(`/rooms/${roomId}/members/${userId}`, {
    method: "PATCH",
    headers: json(session),
    body: JSON.stringify({ eventId: nextEventId(), role }),
  });
const removeMember = (app: App, session: Headers, roomId: string, userId: string) =>
  app.request(`/rooms/${roomId}/members/${userId}`, {
    method: "DELETE",
    headers: json(session),
    body: JSON.stringify({ eventId: nextEventId() }),
  });

// fails if: an added person does not see the Room, or a resend of the same change writes it again
it("an admin adds a person: 201 with member.added, the person sees the Room and its history, a resend is 200", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada: a, bea: b, roomId } = await scenario(app, deps);
  const eventId = nextEventId();

  const added = await expectJson(await addMember(app, a.session, roomId, b.userId, eventId), 201, RoomEvent);
  const again = await expectJson(await addMember(app, a.session, roomId, b.userId, eventId), 200, RoomEvent);

  expect(added).toEqual({
    seq: 1,
    eventId,
    type: "member.added",
    author: { type: "user", id: a.userId },
    payload: { userId: b.userId, name: "Bea" },
    createdAt: "2026-01-01T00:00:00.000Z",
  });
  expect(again).toEqual(added);
  const list = await expectJson(await app.request("/rooms", { headers: b.session }), 200, RoomListResponse);
  expect(list.rooms.map((room) => room.id)).toEqual([roomId]);
  const history = await expectJson(
    await app.request(`/rooms/${roomId}/events`, { headers: b.session }),
    200,
    RoomEventsResponse,
  );
  expect(history.events.map((event) => event.type)).toEqual(["member.added"]);
});

// fails if: the admin's picker offers people already in the Room, people of another workspace, or is open to members
it("the candidates are the people of the workspace not in the Room, only for an admin", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada: a, bea: b, cy: c, zed: z, roomId } = await scenario(app, deps);
  await expectJson(await addMember(app, a.session, roomId, b.userId), 201, RoomEvent);

  const candidates = await expectJson(
    await app.request(`/rooms/${roomId}/candidates`, { headers: a.session }),
    200,
    RoomCandidatesResponse,
  );

  expect(candidates).toEqual({
    people: [{ userId: c.userId, name: "Cy", email: "cy@acme.test", missingCollections: [] }],
  });
  const asMember = await app.request(`/rooms/${roomId}/candidates`, { headers: b.session });
  expect((await expectJson(asMember, 403, Problem)).code).toBe("forbidden");
  const asOutsider = await app.request(`/rooms/${roomId}/candidates`, { headers: z.session });
  expect((await expectJson(asOutsider, 404, Problem)).code).toBe("not_found");
});

// fails if: a member's direct API call adds, promotes, demotes or removes someone
it("a member's direct calls to add, promote, demote and remove are refused with 403, and nothing changes", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada: a, bea: b, cy: c, roomId } = await scenario(app, deps);
  await expectJson(await addMember(app, a.session, roomId, b.userId), 201, RoomEvent);

  const refused = [
    await addMember(app, b.session, roomId, c.userId),
    await changeRole(app, b.session, roomId, b.userId, "admin"),
    await changeRole(app, b.session, roomId, a.userId, "member"),
    await removeMember(app, b.session, roomId, a.userId),
  ];

  for (const res of refused) expect((await expectJson(res, 403, Problem)).code).toBe("forbidden");
  const room = await expectJson(await app.request(`/rooms/${roomId}`, { headers: a.session }), 200, RoomResponse);
  expect(room.members.map((member) => `${member.name}:${member.role}`).sort()).toEqual(["Ada:admin", "Bea:member"]);
});

// fails if: a person outside the Room, of the workspace or not, learns it exists through the member routes
it("a person outside the Room gets 404 for every member route", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada: a, cy: c, zed: z, roomId } = await scenario(app, deps);

  for (const outsider of [c, z]) {
    const responses = [
      await addMember(app, outsider.session, roomId, outsider.userId),
      await changeRole(app, outsider.session, roomId, a.userId, "member"),
      await removeMember(app, outsider.session, roomId, a.userId),
    ];
    for (const res of responses) expect((await expectJson(res, 404, Problem)).code).toBe("not_found");
  }
});

// fails if: a person of another workspace can be added to the Room
it("adding a person of another workspace is refused with 404", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada: a, zed: z, roomId } = await scenario(app, deps);

  const res = await addMember(app, a.session, roomId, z.userId);

  expect((await expectJson(res, 404, Problem)).code).toBe("not_found");
  const list = await expectJson(await app.request("/rooms", { headers: z.session }), 200, RoomListResponse);
  // Only the default Room of Zed's own workspace (#115).
  expect(list.rooms.map((room) => room.name)).toEqual(["General"]);
});

// fails if: the last admin can leave, be demoted, or the refusal does not say what to do
it("the last admin cannot leave nor be demoted: 409 telling to promote another member first", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada: a, bea: b, roomId } = await scenario(app, deps);
  await expectJson(await addMember(app, a.session, roomId, b.userId), 201, RoomEvent);

  for (const res of [
    await removeMember(app, a.session, roomId, a.userId),
    await changeRole(app, a.session, roomId, a.userId, "member"),
  ]) {
    const problem = await expectJson(res, 409, Problem);
    expect([problem.code, problem.detail]).toEqual([
      "last_admin",
      "A Room always keeps an admin. Make another member an admin first.",
    ]);
  }
});

// fails if: promoting, demoting and removing do not write their events with the author, or a removed person still reads
it("promote, demote and remove write their events; the removed person gets 404 for the Room and its history", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada: a, bea: b, roomId } = await scenario(app, deps);
  await expectJson(await addMember(app, a.session, roomId, b.userId), 201, RoomEvent);

  const promoted = await expectJson(await changeRole(app, a.session, roomId, b.userId, "admin"), 201, RoomEvent);
  const demoted = await expectJson(await changeRole(app, b.session, roomId, b.userId, "member"), 201, RoomEvent);
  const removed = await expectJson(await removeMember(app, a.session, roomId, b.userId), 201, RoomEvent);

  expect(
    [promoted, demoted, removed].map((event) => [event.seq, event.type, "id" in event.author && event.author.id]),
  ).toEqual([
    [2, "member.promoted", a.userId],
    [3, "member.demoted", b.userId],
    [4, "member.removed", a.userId],
  ]);
  expect((await app.request(`/rooms/${roomId}`, { headers: b.session })).status).toBe(404);
  expect((await app.request(`/rooms/${roomId}/events`, { headers: b.session })).status).toBe(404);
  const list = await expectJson(await app.request("/rooms", { headers: b.session }), 200, RoomListResponse);
  expect(list.rooms).toEqual([]);
});

// fails if: a member route answers a resent eventId of another type of event, or of another person, with that event
// (#162)
it("a resent eventId of a message by a member route is a 409 without the event, and a removed person gets 404", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada: a, bea: b, cy: c, roomId } = await scenario(app, deps);
  await expectJson(await addMember(app, a.session, roomId, b.userId), 201, RoomEvent);
  const secret = nextEventId();
  await expectJson(
    await app.request(`/rooms/${roomId}/messages`, {
      method: "POST",
      headers: json(a.session),
      body: JSON.stringify({ eventId: secret, text: "Launch on Monday" }),
    }),
    201,
    RoomEvent,
  );
  const leave = (session: Headers, userId: string) =>
    app.request(`/rooms/${roomId}/members/${userId}`, {
      method: "DELETE",
      headers: json(session),
      body: JSON.stringify({ eventId: secret }),
    });
  const promote = (session: Headers) =>
    app.request(`/rooms/${roomId}/members/${c.userId}`, {
      method: "PATCH",
      headers: json(session),
      body: JSON.stringify({ eventId: secret, role: "admin" }),
    });

  const conflicts = [await addMember(app, a.session, roomId, c.userId, secret), await leave(b.session, b.userId)];
  for (const res of conflicts) {
    const body = await res.text();
    expect(body).not.toContain("Launch on Monday");
    expect(res.status).toBe(409);
    expect(Problem.parse(JSON.parse(body)).code).toBe("event_id_conflict");
  }
  await expectJson(await removeMember(app, a.session, roomId, b.userId), 201, RoomEvent);
  for (const res of [
    await addMember(app, b.session, roomId, c.userId, secret),
    await promote(b.session),
    await leave(b.session, b.userId),
  ]) {
    expect((await expectJson(res, 404, Problem)).code).toBe("not_found");
  }
  const log = await expectJson(
    await app.request(`/rooms/${roomId}/events`, { headers: a.session }),
    200,
    RoomEventsResponse,
  );
  expect(log.events.map((event) => event.type)).toEqual(["member.added", "message.posted", "member.removed"]);
});
