import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { signIn } from "../../testing/sign-in.ts";
import { testWorker } from "../../testing/worker.ts";
import { createWorkspace, invitePerson, resolveViewer, type Viewer } from "../identity/index.ts";
import { entryAccess } from "../library/index.ts";
import { acceptInviteIntoDefaultRoom } from "./accept-invite-into-default-room.ts";
import { getRoom } from "./get-room.ts";
import { listRoomEvents } from "./list-room-events.ts";
import { listRooms } from "./list-rooms.ts";
import { removeFromWorkspace } from "./remove-from-workspace.ts";
import { removeRoomMember } from "./remove-room-member.ts";
import { insertRoom } from "./rooms.repo.ts";

// The default Room of the workspace (#115): created with the workspace, with everyone who joins it.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

let eventCounter = 0;
const nextEventId = () => {
  eventCounter += 1;
  return `0199e5c2-7f3a-7b4c-8d5e-${eventCounter.toString().padStart(12, "0")}`;
};

async function viewerOf(deps: TestDeps, headers: Headers): Promise<Viewer> {
  const viewer = await resolveViewer(deps, headers);
  if (!viewer) throw new Error("not signed in");
  return viewer;
}

/** An Owner invites `account`, who signs in; returns the invitee's session and the token of their link. */
async function invitedPerson(deps: TestDeps, owner: AuthContext, account: typeof grace) {
  const sent = await invitePerson(deps, owner, { email: account.email });
  if (!sent.ok) throw new Error(sent.error.code);
  const token = new URL(deps.mailer.lastLinkTo(account.email)).hash.replace(/^#token=/, "");
  return { headers: await signIn(deps, "google", account), token };
}

/** `account` accepts an invite of `owner`'s workspace; returns who they act as in it. */
async function joinedThroughInvite(deps: TestDeps, owner: AuthContext, account: typeof grace): Promise<AuthContext> {
  const { headers, token } = await invitedPerson(deps, owner, account);
  // A day after the workspace was created: the Room lists its members in the order they came in.
  const nextDay = { ...deps, clock: { now: () => new Date("2026-01-02T00:00:00.000Z") } };
  const joined = await acceptInviteIntoDefaultRoom(nextDay, await viewerOf(deps, headers), token, entryAccess);
  if (!joined.ok) throw new Error(joined.error.code);
  const auth = (await viewerOf(deps, headers)).auth;
  if (!auth) throw new Error("the invitee acts in no workspace");
  return auth;
}

/** The Room's members as `name:role` and its member events as `type:name`, as `reader` sees them. */
async function roomAsSeenBy(deps: TestDeps, reader: AuthContext, roomId: string) {
  const room = await getRoom(deps, reader, roomId);
  const log = await listRoomEvents(deps, reader, { roomId, limit: 50 });
  if (!room.ok || !log.ok) return "room_not_found";
  return {
    name: room.value.name,
    members: room.value.members.map((member) => `${member.name}:${member.role}`),
    events: log.value.events.map((event) =>
      event.type === "message.posted" ? event.type : `${event.type}:${"name" in event.payload && event.payload.name}`,
    ),
  };
}

/** The id of the only Room `person` is in. */
async function onlyRoomOf(deps: TestDeps, person: AuthContext): Promise<string> {
  const rooms = await listRooms(deps, person);
  if (rooms.length !== 1 || !rooms[0]) throw new Error(`expected one Room, got ${rooms.length}`);
  return rooms[0].id;
}

// fails if: a new workspace has no default Room, its creator is not the Room's admin, or the creation is not logged
it("creating a workspace creates its default Room, General, with the Owner as its admin", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);

  const rooms = await listRooms(deps, owner.auth);

  expect(rooms.map((room) => room.name)).toEqual(["General"]);
  const roomId = await onlyRoomOf(deps, owner.auth);
  expect(await roomAsSeenBy(deps, owner.auth, roomId)).toEqual({ name: "General", members: ["Ada:admin"], events: [] });
  expect(deps.logger.lines).toContainEqual(
    expect.objectContaining({
      level: "info",
      msg: "default room created",
      roomId: `room_${roomId}`,
      workspaceId: `workspace_${owner.auth.workspaceId}`,
    }),
  );
});

// fails if: the workspace commits apart from its default Room, or a workspace can have two default Rooms
it("when the default Room cannot be written, no workspace is created", async () => {
  const deps = makeTestDeps();
  const headers = await signIn(deps, "google", ada);
  const viewer = await viewerOf(deps, headers);
  let workspaceId = "";

  const creating = createWorkspace(deps, viewer, { name: "Acme" }, async (tx, auth) => {
    workspaceId = auth.workspaceId;
    const now = deps.clock.now();
    await insertRoom(tx, auth, { id: uuidv7(now), name: "General", createdAt: now, isDefault: true });
    await insertRoom(tx, auth, { id: uuidv7(now), name: "Second", createdAt: now, isDefault: true });
  });

  await expect(creating).rejects.toMatchObject({ cause: { constraint: "room_workspace_id_default_key" } });
  expect((await resolveViewer(deps, headers))?.auth).toBeNull();
  // No domain read lists workspaces nobody belongs to, so the rollback is checked on the rows themselves: a workspace
  // written outside the transaction would be left behind here, orphaned.
  const sql = testWorker().db.$client;
  const left = await sql.query(
    "select (select count(*) from workspace where id = $1)::int as workspaces, (select count(*) from room where workspace_id = $1)::int as rooms",
    [workspaceId],
  );
  expect(workspaceId).not.toBe("");
  expect(left.rows).toEqual([{ workspaces: 0, rooms: 0 }]);
});

// fails if: the default Room can be deleted or lose its mark, by any path, SQL by hand included
it("deleting the default Room is refused, and so is taking its mark off", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const roomId = await onlyRoomOf(deps, owner.auth);
  const sql = testWorker().db.$client;

  await expect(sql.query("delete from room where id = $1", [roomId])).rejects.toMatchObject({
    constraint: "room_default_kept",
  });
  await expect(sql.query("update room set is_default = false where id = $1", [roomId])).rejects.toMatchObject({
    constraint: "room_default_kept",
  });
  expect(await roomAsSeenBy(deps, owner.auth, roomId)).toEqual({ name: "General", members: ["Ada:admin"], events: [] });
});

// fails if: accepting an invite leaves the person outside the default Room, or enters it without the event
it("a person who accepts an invite joins the default Room as a member", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const roomId = await onlyRoomOf(deps, owner.auth);

  const invitee = await joinedThroughInvite(deps, owner.auth, grace);

  expect((await listRooms(deps, invitee)).map((room) => room.id)).toEqual([roomId]);
  expect(await roomAsSeenBy(deps, invitee, roomId)).toEqual({
    name: "General",
    members: ["Ada:admin", "Grace:member"],
    events: ["member.added:Grace"],
  });
});

// fails if: the default Room refuses a person leaving it, or leaving takes it away from the others
it("a person leaves the default Room, and it goes on for the others", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const roomId = await onlyRoomOf(deps, owner.auth);
  const invitee = await joinedThroughInvite(deps, owner.auth, grace);

  const left = await removeRoomMember(deps, invitee, { roomId, eventId: nextEventId(), userId: invitee.userId });

  expect(left.ok).toBe(true);
  expect(await listRooms(deps, invitee)).toEqual([]);
  expect(await roomAsSeenBy(deps, owner.auth, roomId)).toEqual({
    name: "General",
    members: ["Ada:admin"],
    events: ["member.added:Grace", "member.removed:Grace"],
  });
});

// fails if: a person removed from the workspace stays in its default Room
it("a person removed from the workspace leaves the default Room with it", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const roomId = await onlyRoomOf(deps, owner.auth);
  const invitee = await joinedThroughInvite(deps, owner.auth, grace);

  expect(await removeFromWorkspace(deps, owner.auth, { userId: invitee.userId })).toEqual({ ok: true, value: null });

  expect(await roomAsSeenBy(deps, owner.auth, roomId)).toEqual({
    name: "General",
    members: ["Ada:admin"],
    events: ["member.added:Grace", "member.removed:Grace"],
  });
});

// fails if: two workspaces share a default Room, or a person reaches the default Room of another workspace
it("each workspace has its own default Room, and a person of another workspace gets not found for it", async () => {
  const deps = makeTestDeps();
  const acme = await ownerOfNewWorkspace(deps, ada, "Acme");
  const globex = await ownerOfNewWorkspace(deps, linus, "Globex");
  const acmeRoom = await onlyRoomOf(deps, acme.auth);
  const globexRoom = await onlyRoomOf(deps, globex.auth);

  expect(acmeRoom).not.toBe(globexRoom);
  expect(await roomAsSeenBy(deps, globex.auth, acmeRoom)).toBe("room_not_found");
  expect(await roomAsSeenBy(deps, acme.auth, globexRoom)).toBe("room_not_found");
  expect(await roomAsSeenBy(deps, globex.auth, globexRoom)).toEqual({
    name: "General",
    members: ["Linus:admin"],
    events: [],
  });
});

// fails if: an invite to a workspace created before default Rooms existed can no longer be accepted
it("a workspace without a default Room, from before #115, still takes in a person who accepts an invite", async () => {
  const deps = makeTestDeps();
  const headers = await signIn(deps, "google", ada);
  const created = await createWorkspace(deps, await viewerOf(deps, headers), { name: "Acme" }, async () => undefined);
  if (!created.ok) throw new Error(created.error.code);
  const owner = (await viewerOf(deps, headers)).auth;
  if (!owner) throw new Error("the Owner acts in no workspace");

  const invitee = await joinedThroughInvite(deps, owner, grace);

  expect(invitee.workspaceId).toBe(owner.workspaceId);
  expect(await listRooms(deps, invitee)).toEqual([]);
});
