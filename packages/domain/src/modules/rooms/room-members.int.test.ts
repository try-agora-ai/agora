import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { joinWorkspace } from "../../testing/join-workspace.ts";
import { signIn } from "../../testing/sign-in.ts";
import { testWorker } from "../../testing/worker.ts";
import { createWorkspace, resolveViewer } from "../identity/index.ts";
import { addRoomMember } from "./add-room-member.ts";
import { changeMemberRole } from "./change-member-role.ts";
import { createRoom } from "./create-room.ts";
import { getRoom } from "./get-room.ts";
import { listRoomCandidates } from "./list-room-candidates.ts";
import { listRoomEvents } from "./list-room-events.ts";
import { listRooms } from "./list-rooms.ts";
import { postMessage } from "./post-message.ts";
import { removeFromWorkspace } from "./remove-from-workspace.ts";
import { removeRoomMember } from "./remove-room-member.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

let eventCounter = 0;
const nextEventId = () => {
  eventCounter += 1;
  return `0199e5c2-7f3a-7b4c-8d5e-${eventCounter.toString().padStart(12, "0")}`;
};

async function authOf(deps: TestDeps, session: Headers): Promise<AuthContext> {
  const auth = (await resolveViewer(deps, session))?.auth;
  if (!auth) throw new Error("the person must act in a workspace");
  return auth;
}

async function person(deps: TestDeps, name: string, workspaceId: string): Promise<AuthContext> {
  const lower = name.toLowerCase();
  const session = await signIn(deps, "google", { subject: `google-${lower}`, email: `${lower}@acme.test`, name });
  await joinWorkspace(deps, session, workspaceId, "member");
  return authOf(deps, session);
}

/** Ada's workspace and Room, with Bea and Cy in the workspace but not in the Room yet. */
async function scenario(deps: TestDeps) {
  const adaSession = await signIn(deps, "google", { subject: "google-ada", email: "ada@acme.test", name: "Ada" });
  const viewer = await resolveViewer(deps, adaSession);
  if (!viewer) throw new Error("no viewer after signing in");
  const workspace = await createWorkspace(deps, viewer, adaSession, { name: "Acme" });
  if (!workspace.ok) throw new Error(workspace.error.code);
  const ada = await authOf(deps, adaSession);
  const room = await createRoom(deps, ada, { name: "Product launch" });
  if (!room.ok) throw new Error(room.error.code);
  const bea = await person(deps, "Bea", ada.workspaceId);
  const cy = await person(deps, "Cy", ada.workspaceId);
  return { ada, bea, cy, roomId: room.value.id };
}

const add = (deps: TestDeps, actor: AuthContext, roomId: string, target: AuthContext) =>
  addRoomMember(deps, actor, { roomId, eventId: nextEventId(), userId: target.userId });
const promote = (deps: TestDeps, actor: AuthContext, roomId: string, target: AuthContext) =>
  changeMemberRole(deps, actor, { roomId, eventId: nextEventId(), userId: target.userId, role: "admin" });
const demote = (deps: TestDeps, actor: AuthContext, roomId: string, target: AuthContext) =>
  changeMemberRole(deps, actor, { roomId, eventId: nextEventId(), userId: target.userId, role: "member" });
const remove = (deps: TestDeps, actor: AuthContext, roomId: string, target: AuthContext) =>
  removeRoomMember(deps, actor, { roomId, eventId: nextEventId(), userId: target.userId });

const codeOf = (result: { ok: boolean; error?: { code: string } }) => (result.ok ? "ok" : result.error?.code);

/** The members of the Room as one of them reads it: name and role, by name (the test clock gives them all one time). */
async function membersSeenBy(deps: TestDeps, viewer: AuthContext, roomId: string) {
  const room = await getRoom(deps, viewer, roomId);
  if (!room.ok) throw new Error(room.error.code);
  return room.value.members.map((member) => `${member.name}:${member.role}`).sort();
}

/**
 * Runs `race` while a test connection holds the Room's row lock, and lets it go only when Postgres shows `waiters`
 * transactions of this database waiting on a lock: every racer is past its reads outside the transaction, and they
 * meet at the lock at the same time instead of by luck of the scheduler.
 */
async function meetingAtTheRoomLock<T>(roomId: string, waiters: number, race: () => Promise<T>): Promise<T> {
  const holder = await testWorker().db.$client.connect();
  try {
    await holder.query("begin");
    await holder.query("select id from room where id = $1 for update", [roomId]);
    const pending = race();
    await expect
      .poll(
        async () =>
          // Through the pool, not `holder`: inside a transaction pg_stat_activity is a snapshot that never changes.
          (
            await testWorker().db.$client.query<{ n: number }>(
              `select count(*)::int as n from pg_stat_activity
               where datname = current_database() and wait_event_type = 'Lock'`,
            )
          ).rows[0]?.n,
        { timeout: 5_000, interval: 10 },
      )
      .toBe(waiters);
    await holder.query("commit");
    return await pending;
  } finally {
    holder.release();
  }
}

// fails if: the only admin can leave or be removed, which leaves a Room nobody can manage
it("the last admin cannot leave the Room, and the Room keeps them as admin", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId } = await scenario(deps);
  expect(codeOf(await add(deps, ada, roomId, bea))).toBe("ok");

  expect(codeOf(await remove(deps, ada, roomId, ada))).toBe("last_admin");

  expect(await membersSeenBy(deps, ada, roomId)).toEqual(["Ada:admin", "Bea:member"]);
});

// fails if: the admin count is read outside the Room's lock, so two admins leaving at once both see the other one
it("the two last admins leaving at the same time: exactly one is refused, and one admin is left", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cy, roomId } = await scenario(deps);
  expect(codeOf(await add(deps, ada, roomId, bea))).toBe("ok");
  expect(codeOf(await add(deps, ada, roomId, cy))).toBe("ok");
  expect(codeOf(await promote(deps, ada, roomId, bea))).toBe("ok");

  const results = await meetingAtTheRoomLock(roomId, 2, () =>
    Promise.all([remove(deps, ada, roomId, ada), remove(deps, bea, roomId, bea)]),
  );

  expect(results.map(codeOf).sort()).toEqual(["last_admin", "ok"]);
  const members = await membersSeenBy(deps, cy, roomId);
  expect(members.filter((member) => member.endsWith(":admin"))).toHaveLength(1);
  expect(members).toContain("Cy:member");
});

// fails if: an added person does not get the Room in their list or cannot read its history
it("an admin adds a person of the workspace: the person sees the Room and its history", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId } = await scenario(deps);
  expect(await listRooms(deps, bea)).toEqual([]);

  const added = await add(deps, ada, roomId, bea);

  expect(codeOf(added)).toBe("ok");
  expect((await listRooms(deps, bea)).map((room) => room.name)).toEqual(["Product launch"]);
  const history = await listRoomEvents(deps, bea, { roomId, limit: 50 });
  if (!history.ok) throw new Error(history.error.code);
  expect(history.value.events.map((event) => [event.seq, event.type, event.author.id, event.payload])).toEqual([
    [1, "member.added", ada.userId, { userId: bea.userId, name: "Bea" }],
  ]);
});

// fails if: a person of another workspace enters the Room, or the refusal is not counted by reason
it("adding a person of another workspace is refused, and canJoin's refusal is logged with its reason", async () => {
  const deps = makeTestDeps();
  const { ada, roomId } = await scenario(deps);
  const zedSession = await signIn(deps, "google", { subject: "google-zed", email: "zed@other.test", name: "Zed" });
  const zedViewer = await resolveViewer(deps, zedSession);
  if (!zedViewer) throw new Error("no viewer after signing in");
  const other = await createWorkspace(deps, zedViewer, zedSession, { name: "Other" });
  if (!other.ok) throw new Error(other.error.code);
  const zed = await authOf(deps, zedSession);

  expect(codeOf(await add(deps, ada, roomId, zed))).toBe("person_not_found");

  expect(await membersSeenBy(deps, ada, roomId)).toEqual(["Ada:admin"]);
  expect(await listRooms(deps, zed)).toEqual([]);
  expect(deps.logger.lines.filter((line) => line.msg === "room join refused").map((line) => line.reason)).toEqual([
    "not_in_workspace",
  ]);
});

// fails if: a person already in the Room is added a second time
it("adding someone already in the Room is refused", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId } = await scenario(deps);
  expect(codeOf(await add(deps, ada, roomId, bea))).toBe("ok");

  expect(codeOf(await add(deps, ada, roomId, bea))).toBe("already_a_member");
  expect(codeOf(await add(deps, ada, roomId, ada))).toBe("already_a_member");
});

// fails if: sending the same change again writes it twice
it("sending a change again with the same eventId returns the stored event and changes nothing", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId } = await scenario(deps);
  const input = { roomId, eventId: nextEventId(), userId: bea.userId };

  const first = await addRoomMember(deps, ada, input);
  const again = await addRoomMember(deps, ada, input);

  expect(first.ok && again.ok && [first.value.resent, again.value.resent, again.value.event.seq]).toEqual([
    false,
    true,
    1,
  ]);
});

// fails if: promoting does not make the member an admin, so they cannot manage the Room
it("a promoted member becomes an admin and can add people", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cy, roomId } = await scenario(deps);
  expect(codeOf(await add(deps, ada, roomId, bea))).toBe("ok");

  expect(codeOf(await promote(deps, ada, roomId, bea))).toBe("ok");

  expect(await membersSeenBy(deps, ada, roomId)).toEqual(["Ada:admin", "Bea:admin"]);
  expect(codeOf(await add(deps, bea, roomId, cy))).toBe("ok");
  expect(codeOf(await promote(deps, ada, roomId, bea))).toBe("role_unchanged");
});

// fails if: a demoted admin leaves the Room or keeps the admin role
it("an admin demotes another admin, who stays in the Room as a member and can no longer add people", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cy, roomId } = await scenario(deps);
  expect(codeOf(await add(deps, ada, roomId, bea))).toBe("ok");
  expect(codeOf(await promote(deps, ada, roomId, bea))).toBe("ok");

  expect(codeOf(await demote(deps, ada, roomId, bea))).toBe("ok");

  expect(await membersSeenBy(deps, bea, roomId)).toEqual(["Ada:admin", "Bea:member"]);
  expect(codeOf(await add(deps, bea, roomId, cy))).toBe("not_room_admin");
});

// fails if: an admin cannot give up their own role while another admin remains
it("an admin gives up their own role when there is another admin", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId } = await scenario(deps);
  expect(codeOf(await add(deps, ada, roomId, bea))).toBe("ok");
  expect(codeOf(await promote(deps, ada, roomId, bea))).toBe("ok");

  expect(codeOf(await demote(deps, ada, roomId, ada))).toBe("ok");

  expect(await membersSeenBy(deps, ada, roomId)).toEqual(["Ada:member", "Bea:admin"]);
});

// fails if: the last admin can drop their own role
it("the last admin cannot be demoted, not even by themself", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId } = await scenario(deps);
  expect(codeOf(await add(deps, ada, roomId, bea))).toBe("ok");

  expect(codeOf(await demote(deps, ada, roomId, ada))).toBe("last_admin");

  expect(await membersSeenBy(deps, ada, roomId)).toEqual(["Ada:admin", "Bea:member"]);
});

// fails if: the actor's role is read outside the Room's lock, so two admins demoting each other both win
it("the two last admins demoting each other at the same time: exactly one is refused, and one admin is left", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId } = await scenario(deps);
  expect(codeOf(await add(deps, ada, roomId, bea))).toBe("ok");
  expect(codeOf(await promote(deps, ada, roomId, bea))).toBe("ok");

  const results = await meetingAtTheRoomLock(roomId, 2, () =>
    Promise.all([demote(deps, ada, roomId, bea), demote(deps, bea, roomId, ada)]),
  );

  expect(results.filter((result) => !result.ok)).toHaveLength(1);
  const members = await membersSeenBy(deps, ada, roomId);
  expect(members.filter((member) => member.endsWith(":admin"))).toHaveLength(1);
});

// fails if: a member, or a person outside the Room, can add, promote, demote or remove someone else
it("a member is refused every admin action, and a person outside the Room gets not found", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cy, roomId } = await scenario(deps);
  expect(codeOf(await add(deps, ada, roomId, bea))).toBe("ok");

  const attempts = (actor: AuthContext) =>
    Promise.all([
      add(deps, actor, roomId, cy),
      promote(deps, actor, roomId, actor),
      demote(deps, actor, roomId, ada),
      remove(deps, actor, roomId, ada),
    ]);

  expect((await attempts(bea)).map(codeOf)).toEqual([
    "not_room_admin",
    "not_room_admin",
    "not_room_admin",
    "not_room_admin",
  ]);
  expect((await attempts(cy)).map(codeOf)).toEqual([
    "room_not_found",
    "room_not_found",
    "room_not_found",
    "room_not_found",
  ]);
  expect(await membersSeenBy(deps, ada, roomId)).toEqual(["Ada:admin", "Bea:member"]);
});

// fails if: a person of another workspace learns that the Room exists
it("a person of another workspace gets not found for every change", async () => {
  const deps = makeTestDeps();
  const { ada, roomId } = await scenario(deps);
  const zedSession = await signIn(deps, "google", { subject: "google-zed", email: "zed@other.test", name: "Zed" });
  const zedViewer = await resolveViewer(deps, zedSession);
  if (!zedViewer) throw new Error("no viewer after signing in");
  const other = await createWorkspace(deps, zedViewer, zedSession, { name: "Other" });
  if (!other.ok) throw new Error(other.error.code);
  const zed = await authOf(deps, zedSession);

  expect(codeOf(await add(deps, zed, roomId, zed))).toBe("room_not_found");
  expect(codeOf(await remove(deps, zed, roomId, ada))).toBe("room_not_found");
  expect(codeOf(await demote(deps, zed, roomId, ada))).toBe("room_not_found");
});

// fails if: a member leaves without the event, or a removed person still reads the Room
it("a member leaves the Room: member.removed is in the log, and they no longer see or read the Room", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cy, roomId } = await scenario(deps);
  expect(codeOf(await add(deps, ada, roomId, bea))).toBe("ok");
  expect(codeOf(await add(deps, ada, roomId, cy))).toBe("ok");
  expect(codeOf(await promote(deps, ada, roomId, bea))).toBe("ok");
  expect(codeOf(await demote(deps, bea, roomId, bea))).toBe("ok");

  expect(codeOf(await remove(deps, cy, roomId, cy))).toBe("ok");
  expect(codeOf(await remove(deps, ada, roomId, bea))).toBe("ok");

  expect(await listRooms(deps, bea)).toEqual([]);
  expect(codeOf(await listRoomEvents(deps, bea, { roomId, limit: 50 }))).toBe("room_not_found");
  const log = await listRoomEvents(deps, ada, { roomId, limit: 50 });
  if (!log.ok) throw new Error(log.error.code);
  expect(
    log.value.events.map((event) => [
      event.seq,
      event.type,
      event.author.id,
      "userId" in event.payload && event.payload.userId,
    ]),
  ).toEqual([
    [1, "member.added", ada.userId, bea.userId],
    [2, "member.added", ada.userId, cy.userId],
    [3, "member.promoted", ada.userId, bea.userId],
    [4, "member.demoted", bea.userId, bea.userId],
    [5, "member.removed", cy.userId, cy.userId],
    [6, "member.removed", ada.userId, bea.userId],
  ]);
  expect(
    deps.logger.lines
      .filter((line) => line.msg === "room member change refused" || line.msg === "room member changed")
      .map((line) => line.change),
  ).toEqual(["member.added", "member.added", "member.promoted", "member.demoted", "member.removed", "member.removed"]);
});

// fails if: removing or leaving deletes the participation instead of marking it removed (ADR-0024), or a removed
// person cannot be added again
it("removing and leaving keep the participation recorded as removed, with the date, and the person can come back", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cy, roomId } = await scenario(deps);
  expect(codeOf(await add(deps, ada, roomId, bea))).toBe("ok");
  expect(codeOf(await add(deps, ada, roomId, cy))).toBe("ok");

  expect(codeOf(await remove(deps, ada, roomId, bea))).toBe("ok");
  expect(codeOf(await remove(deps, cy, roomId, cy))).toBe("ok");
  expect(codeOf(await add(deps, ada, roomId, bea))).toBe("ok");

  expect(await membersSeenBy(deps, ada, roomId)).toEqual(["Ada:admin", "Bea:member"]);
  expect(codeOf(await listRoomEvents(deps, cy, { roomId, limit: 50 }))).toBe("room_not_found");
  // The record itself is what ADR-0024 keeps, so the test reads the table: no use case lists past participations.
  const { rows } = await testWorker().db.$client.query<{ user_id: string; status: string; removed: boolean }>(
    `select user_id, status, removed_at is not null as removed from room_member
     where room_id = $1 and user_id <> $2`,
    [roomId, ada.userId],
  );
  const names = new Map([
    [bea.userId, "Bea"],
    [cy.userId, "Cy"],
  ]);
  // The test clock gives every row the same time, so the order is not part of the expectation.
  expect(rows.map((row) => `${names.get(row.user_id)}:${row.status}:${row.removed}`).sort()).toEqual([
    "Bea:active:false",
    "Bea:removed:true",
    "Cy:removed:true",
  ]);
});

// fails if: "Add people" offers a person removed from the workspace, with their name, email and id (ADR-0024;
// review of #132)
it("a person removed from the workspace is not among the candidates to add to a Room", async () => {
  const deps = makeTestDeps();
  const { ada, cy, roomId } = await scenario(deps);
  expect(await removeFromWorkspace(deps, ada, { userId: cy.userId })).toEqual({ ok: true, value: null });

  const candidates = await listRoomCandidates(deps, ada, roomId);

  expect(candidates.ok && candidates.value.map((person) => person.name)).toEqual(["Bea"]);
});

/** Every write to the log of the Room, sent with a given eventId by `actor`; the target is Cy where there is one. */
const everyWrite = (deps: TestDeps, actor: AuthContext, roomId: string, eventId: string, cy: AuthContext) => ({
  post: () => postMessage(deps, actor, { roomId, eventId, text: "Hello" }),
  add: () => addRoomMember(deps, actor, { roomId, eventId, userId: cy.userId }),
  promote: () => changeMemberRole(deps, actor, { roomId, eventId, userId: cy.userId, role: "admin" }),
  demote: () => changeMemberRole(deps, actor, { roomId, eventId, userId: cy.userId, role: "member" }),
  remove: () => removeRoomMember(deps, actor, { roomId, eventId, userId: actor.userId }),
});

async function eventCount(deps: TestDeps, viewer: AuthContext, roomId: string) {
  const log = await listRoomEvents(deps, viewer, { roomId, limit: 50 });
  if (!log.ok) throw new Error(log.error.code);
  return log.value.events.length;
}

// fails if: a person removed from the Room gets a stored event back by resending its eventId (#162)
it("a person removed from the Room who resends the eventId of a message gets room_not_found from every write", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cy, roomId } = await scenario(deps);
  expect(codeOf(await add(deps, ada, roomId, bea))).toBe("ok");
  const secret = nextEventId();
  expect(codeOf(await postMessage(deps, ada, { roomId, eventId: secret, text: "Launch on Monday" }))).toBe("ok");
  expect(codeOf(await remove(deps, ada, roomId, bea))).toBe("ok");

  const writes = everyWrite(deps, bea, roomId, secret, cy);
  const answers = {
    post: codeOf(await writes.post()),
    add: codeOf(await writes.add()),
    promote: codeOf(await writes.promote()),
    demote: codeOf(await writes.demote()),
    remove: codeOf(await writes.remove()),
  };

  expect(answers).toEqual({
    post: "room_not_found",
    add: "room_not_found",
    promote: "room_not_found",
    demote: "room_not_found",
    remove: "room_not_found",
  });
  expect(await eventCount(deps, ada, roomId)).toBe(3);
});

// fails if: a write returns the stored event of another type or of another person for a resent eventId (#162)
it("a member who resends the eventId of another type of event, or of another person, gets a conflict without the event", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cy, roomId } = await scenario(deps);
  const added = nextEventId();
  expect(codeOf(await addRoomMember(deps, ada, { roomId, eventId: added, userId: bea.userId }))).toBe("ok");
  const adaMessage = nextEventId();
  expect(codeOf(await postMessage(deps, ada, { roomId, eventId: adaMessage, text: "Launch on Monday" }))).toBe("ok");
  const beaMessage = nextEventId();
  expect(codeOf(await postMessage(deps, bea, { roomId, eventId: beaMessage, text: "Noted" }))).toBe("ok");

  const answers = [
    // Another person's message, by the same operation.
    await everyWrite(deps, bea, roomId, adaMessage, cy).post(),
    // Ada's own events, by an operation of another type.
    await everyWrite(deps, ada, roomId, added, cy).post(),
    await everyWrite(deps, ada, roomId, adaMessage, cy).add(),
    await everyWrite(deps, ada, roomId, adaMessage, cy).promote(),
    await everyWrite(deps, ada, roomId, added, cy).demote(),
    // Another person's event, by an operation of another type that Bea may do: leaving.
    await everyWrite(deps, bea, roomId, adaMessage, cy).remove(),
  ];

  expect(answers).toEqual(Array.from({ length: 6 }, () => ({ ok: false, error: { code: "event_id_conflict" } })));
  // Permission comes first: a member who may not add people is told so, whatever the eventId.
  expect(codeOf(await everyWrite(deps, bea, roomId, beaMessage, cy).add())).toBe("not_room_admin");
  expect(await eventCount(deps, ada, roomId)).toBe(3);
  expect(await membersSeenBy(deps, ada, roomId)).toEqual(["Ada:admin", "Bea:member"]);
});

// fails if: checking the author and the type, or the permission before the lookup, breaks a legitimate resend
it("a resend of each change of members by the same person returns the stored event once", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId } = await scenario(deps);
  expect(codeOf(await add(deps, ada, roomId, bea))).toBe("ok");
  const promoted = { roomId, eventId: nextEventId(), userId: bea.userId, role: "admin" as const };
  const demoted = { roomId, eventId: nextEventId(), userId: bea.userId, role: "member" as const };
  const removed = { roomId, eventId: nextEventId(), userId: bea.userId };

  const results = [
    await changeMemberRole(deps, ada, promoted),
    await changeMemberRole(deps, ada, promoted),
    await changeMemberRole(deps, ada, demoted),
    await changeMemberRole(deps, ada, demoted),
    await removeRoomMember(deps, ada, removed),
    await removeRoomMember(deps, ada, removed),
  ];

  expect(results.map((result) => result.ok && [result.value.resent, result.value.event.seq])).toEqual([
    [false, 2],
    [true, 2],
    [false, 3],
    [true, 3],
    [false, 4],
    [true, 4],
  ]);
  expect(await eventCount(deps, ada, roomId)).toBe(4);
});

// fails if: the permission is read only before the Room's lock, so a person removed while their resend waits for it
// still gets their message back (#162)
it("a person removed while their resend waits for the Room's lock gets room_not_found, not the message", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId } = await scenario(deps);
  expect(codeOf(await add(deps, ada, roomId, bea))).toBe("ok");
  const message = { roomId, eventId: nextEventId(), text: "Launch on Monday" };
  expect(codeOf(await postMessage(deps, bea, message))).toBe("ok");
  const holder = await testWorker().db.$client.connect();

  let resend: ReturnType<typeof postMessage>;
  try {
    await holder.query("begin");
    await holder.query("select id from room where id = $1 for update", [roomId]);
    resend = postMessage(deps, bea, message);
    await expect
      .poll(
        async () =>
          (
            await testWorker().db.$client.query<{ n: number }>(
              `select count(*)::int as n from pg_stat_activity
               where datname = current_database() and wait_event_type = 'Lock'`,
            )
          ).rows[0]?.n,
        { timeout: 5_000, interval: 10 },
      )
      .toBe(1);
    // A removal that commits while the resend waits; the test holds the lock, so it writes the row itself.
    await holder.query(
      "update room_member set status = 'removed', removed_at = now() where room_id = $1 and user_id = $2",
      [roomId, bea.userId],
    );
    await holder.query("commit");
  } finally {
    holder.release();
  }

  expect(await resend).toEqual({ ok: false, error: { code: "room_not_found" } });
});
