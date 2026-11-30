import {
  fromPublicId,
  Problem,
  RoomCreatedResponse,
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
const carl = { subject: "google-carl", email: "carl@globex.test", name: "Carl" };

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;

const json = (session: Headers) => ({ ...Object.fromEntries(session), "content-type": "application/json" });

const postRoom = (app: App, session: Headers, name: string) =>
  app.request("/rooms", { method: "POST", headers: json(session), body: JSON.stringify({ name }) });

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

/** A person of the workspace with `role = member`, who is not in any Room. */
async function workspaceMember(deps: TestDeps, account: typeof ada, workspaceId: string) {
  const session = await signIn(deps, "google", account);
  await joinWorkspace(deps, session, fromPublicId("workspace", workspaceId) ?? "", "member");
  return session;
}

async function createRoom(app: App, session: Headers, name: string) {
  return expectJson(await postRoom(app, session, name), 201, RoomCreatedResponse);
}

// fails if: a person of the same workspace who is not a member of the Room sees it in the list or opens it
it("a person of the same workspace who is not a member gets 404 for the Room and does not see it in the list", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await owner(app, deps, ada, "Acme");
  const bea_ = await workspaceMember(deps, bea, acme.workspace.id);
  const room = await createRoom(app, acme.session, "Product launch");

  const opened = await app.request(`/rooms/${room.id}`, { headers: bea_ });
  const list = await app.request("/rooms", { headers: bea_ });

  expect((await expectJson(opened, 404, Problem)).code).toBe("not_found");
  expect(await expectJson(list, 200, RoomListResponse)).toEqual({ rooms: [] });
});

// fails if: the access denial for not being a member is not counted, or the Room name reaches the log
it("a denied opening is logged with ids and reason, without the Room name", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await owner(app, deps, ada, "Acme");
  const bea_ = await workspaceMember(deps, bea, acme.workspace.id);
  const room = await createRoom(app, acme.session, "Secret merger");

  await app.request(`/rooms/${room.id}`, { headers: bea_ });

  expect(deps.logger.lines).toContainEqual(
    expect.objectContaining({
      msg: "room access denied",
      reason: "not_a_member",
      roomId: room.id,
      workspaceId: acme.workspace.id,
      userId: expect.stringMatching(/^user_/),
    }),
  );
  expect(JSON.stringify(deps.logger.lines)).not.toContain("Secret merger");
});

// fails if: the creator does not find the Room in their list, cannot open it, or is not its admin
it("the creator sees the new Room in the list and opens it with themselves as admin", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await owner(app, deps, ada, "Acme");

  const created = await createRoom(app, acme.session, "  Product launch  ");
  const list = await expectJson(await app.request("/rooms", { headers: acme.session }), 200, RoomListResponse);
  const opened = await expectJson(
    await app.request(`/rooms/${created.id}`, { headers: acme.session }),
    200,
    RoomResponse,
  );

  expect(created).toEqual({
    id: expect.stringMatching(/^room_/),
    name: "Product launch",
    createdAt: "2026-01-01T00:00:00.000Z",
  });
  // Beside the workspace's default Room (#115), created at the same instant of the test clock.
  expect(list.rooms.map((room) => room.name).sort()).toEqual(["General", "Product launch"]);
  expect(list.rooms).toContainEqual({
    ...created,
    mentioned: false,
    agentWorking: false,
    pendingApprovals: 0,
    access: "member",
  });
  expect(opened).toEqual({
    ...created,
    members: [
      { userId: expect.stringMatching(/^user_/), name: "Ada", photoVersion: null, role: "admin", status: "active" },
    ],
    agents: [],
    lastSeq: 0,
    // #420: the creator is the Room's admin, and the reading says what that lets them change.
    canRename: true,
    canManageMembers: true,
    canManageAgents: true,
    // #439: an active Room, which its admin may archive and has nothing to restore.
    archived: false,
    canArchive: true,
    canRestore: false,
    // #988: an active member marks decisions while the Room's memory is on, as it is by default.
    canMarkMemory: true,
    // #1043: no meeting bot is configured in the tests.
    canStartCall: false,
    // #1244: nor a meeting gateway.
    canBringAgentToMeeting: false,
    // #1328: the agents take part naturally by default, and the admin may switch it.
    turnTaking: "natural",
    canChangeTurnTaking: true,
    welcomeNewMembers: true,
    canChangeWelcome: false,
  });
  expect(deps.logger.lines).toContainEqual(
    expect.objectContaining({
      msg: "room created",
      roomId: created.id,
      workspaceId: acme.workspace.id,
      userId: opened.members[0]?.userId,
    }),
  );
  expect(JSON.stringify(deps.logger.lines)).not.toContain("Product launch");
});

// fails if: creating a Room is reserved to the Owner
it("a person with role member in the workspace creates a Room and is its admin, like an Owner", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await owner(app, deps, ada, "Acme");
  const bea_ = await workspaceMember(deps, bea, acme.workspace.id);

  const created = await createRoom(app, bea_, "Design team");
  const opened = await expectJson(await app.request(`/rooms/${created.id}`, { headers: bea_ }), 200, RoomResponse);
  const ownerList = await expectJson(await app.request("/rooms", { headers: acme.session }), 200, RoomListResponse);

  expect(opened.members).toEqual([
    { userId: expect.stringMatching(/^user_/), name: "Bea", photoVersion: null, role: "admin", status: "active" },
  ]);
  // Only the workspace's default Room (#115).
  expect(ownerList.rooms.map((room) => room.name)).toEqual(["General"]);
});

// fails if: a person of another workspace reads a Room by its id, or sees it in their list
it("a person of another workspace gets 404 for the Room, the same as for a Room that does not exist", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await owner(app, deps, ada, "Acme");
  const globex = await owner(app, deps, carl, "Globex");
  const room = await createRoom(app, acme.session, "Product launch");

  const other = await app.request(`/rooms/${room.id}`, { headers: globex.session });
  const missing = await app.request("/rooms/room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4", { headers: acme.session });
  const list = await expectJson(await app.request("/rooms", { headers: globex.session }), 200, RoomListResponse);

  expect((await expectJson(other, 404, Problem)).code).toBe("not_found");
  expect((await expectJson(missing, 404, Problem)).code).toBe("not_found");
  // Only the default Room of Globex itself (#115).
  expect(list.rooms.map((room) => room.name)).toEqual(["General"]);
});

// fails if: an empty, blank or too long name creates a Room, or the refusal does not say what to fix
it.each([
  { name: "empty", input: "", detail: "name: Enter a name for the Room." },
  { name: "only spaces", input: "   \t ", detail: "name: Enter a name for the Room." },
  { name: "81 characters", input: "x".repeat(81), detail: "name: Use at most 80 characters for the Room name." },
])("a Room name that is $name is refused with a clear message, and nothing is created", async ({ input, detail }) => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await owner(app, deps, ada, "Acme");

  const problem = await expectJson(await postRoom(app, acme.session, input), 400, Problem);

  expect(problem.code).toBe("validation_failed");
  expect(problem.detail).toBe(detail);
  const list = await expectJson(await app.request("/rooms", { headers: acme.session }), 200, RoomListResponse);
  // Only the workspace's default Room (#115).
  expect(list.rooms.map((room) => room.name)).toEqual(["General"]);
});

// fails if: the limit of 80 characters refuses a name of exactly 80, or counts the spaces around it
it("a name of 80 characters, with spaces around it, is accepted", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await owner(app, deps, ada, "Acme");

  const created = await createRoom(app, acme.session, `  ${"x".repeat(80)}  `);

  expect(created.name).toBe("x".repeat(80));
});

// fails if: the Room name is unique
it("two Rooms can have the same name", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await owner(app, deps, ada, "Acme");

  const first = await createRoom(app, acme.session, "General");
  const second = await createRoom(app, acme.session, "General");

  const list = await expectJson(await app.request("/rooms", { headers: acme.session }), 200, RoomListResponse);
  expect(first.id).not.toBe(second.id);
  // The workspace's default Room is a General too (#115).
  expect(list.rooms.map((room) => room.name)).toEqual(["General", "General", "General"]);
});

// fails if: the list is not ordered by the most recent activity (the creation, for now)
it("the list shows the most recently created Room first", async () => {
  let now = Date.parse("2026-03-01T10:00:00.000Z");
  const deps = makeTestDeps({ clock: { now: () => new Date(now) } });
  const app = createApp(deps);
  const acme = await owner(app, deps, ada, "Acme");
  now += 60_000;

  for (const name of ["First", "Second", "Third"]) {
    await createRoom(app, acme.session, name);
    now += 60_000;
  }

  const list = await expectJson(await app.request("/rooms", { headers: acme.session }), 200, RoomListResponse);
  expect(list.rooms.map((room) => [room.name, room.access === "member" && room.createdAt])).toEqual([
    ["Third", "2026-03-01T10:03:00.000Z"],
    ["Second", "2026-03-01T10:02:00.000Z"],
    ["First", "2026-03-01T10:01:00.000Z"],
    // The workspace's default Room (#115), created with it.
    ["General", "2026-03-01T10:00:00.000Z"],
  ]);
});

// fails if: an id of another kind reaches the use case instead of being refused at the edge (ADR-0013)
it("a Room id with the wrong prefix is refused with 400", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await owner(app, deps, ada, "Acme");
  const room = await createRoom(app, acme.session, "General");

  const res = await app.request(`/rooms/${room.id.replace("room_", "workspace_")}`, { headers: acme.session });

  expect((await expectJson(res, 400, Problem)).code).toBe("validation_failed");
});

// fails if: a person without a workspace reaches the Rooms
it.each([
  { method: "GET", path: "/rooms" },
  { method: "POST", path: "/rooms", body: { name: "General" } },
])("$method $path without a workspace answers 403 workspace_required", async ({ method, path, body }) => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const session = await signIn(deps, "google", ada);

  const res = await app.request(path, {
    method,
    headers: json(session),
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

  expect((await expectJson(res, 403, Problem)).code).toBe("workspace_required");
});
