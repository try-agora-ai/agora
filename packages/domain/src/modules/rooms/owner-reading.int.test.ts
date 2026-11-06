import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Clock } from "../../platform/clock.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { joinWorkspace } from "../../testing/join-workspace.ts";
import { lockWaiters } from "../../testing/locks.ts";
import { signIn } from "../../testing/sign-in.ts";
import { testWorker } from "../../testing/worker.ts";
import { resolveViewer } from "../identity/index.ts";
import { changeWorkspaceRole, entryAccess } from "../library/index.ts";
import { addRoomMember } from "./add-room-member.ts";
import { createRoom } from "./create-room.ts";
import { createWorkspaceWithDefaultRoom } from "./create-workspace-with-default-room.ts";
import { getRoom } from "./get-room.ts";
import { joinRoom } from "./join-room.ts";
import { listAccessLog } from "./list-access-log.ts";
import { listAllRooms } from "./list-all-rooms.ts";
import { listRoomEvents } from "./list-room-events.ts";
import { postMessage } from "./post-message.ts";
import { removeRoomMember } from "./remove-room-member.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

/** A clock the test moves by hand, to cross the window that keeps one opening per reading session. */
function movableClock(iso: string): Clock & { advance(ms: number): void } {
  let now = new Date(iso).getTime();
  return { now: () => new Date(now), advance: (ms) => (now += ms) };
}

async function authOf(deps: TestDeps, session: Headers): Promise<AuthContext> {
  const auth = (await resolveViewer(deps, session))?.auth;
  if (!auth) throw new Error("the person must act in a workspace");
  return auth;
}

async function person(deps: TestDeps, name: string, workspaceId: string, role: "owner" | "member") {
  const lower = name.toLowerCase();
  const session = await signIn(deps, "google", { subject: `google-${lower}`, email: `${lower}@acme.test`, name });
  await joinWorkspace(deps, session, workspaceId, role);
  return authOf(deps, session);
}

/** Ada creates Acme and its Room; Olga is another Owner and Bea a member, neither in the Room. */
async function scenario(deps: TestDeps) {
  const adaSession = await signIn(deps, "google", { subject: "google-ada", email: "ada@acme.test", name: "Ada" });
  const viewer = await resolveViewer(deps, adaSession);
  if (!viewer) throw new Error("no viewer after signing in");
  const workspace = await createWorkspaceWithDefaultRoom(deps, viewer, { name: "Acme" });
  if (!workspace.ok) throw new Error(workspace.error.code);
  const ada = await authOf(deps, adaSession);
  const room = await createRoom(deps, ada, { name: "Product launch" });
  if (!room.ok) throw new Error(room.error.code);
  const olga = await person(deps, "Olga", ada.workspaceId, "owner");
  const bea = await person(deps, "Bea", ada.workspaceId, "member");
  return { ada, olga, bea, roomId: room.value.id };
}

let eventCounter = 0;
const nextEventId = () => {
  eventCounter += 1;
  return `0199e5c2-7f3a-7b4c-8d5e-${eventCounter.toString().padStart(12, "0")}`;
};

const codeOf = (result: { ok: boolean; error?: { code: string } }) => (result.ok ? "ok" : result.error?.code);

/** The log of the Room as a member reads it: each change of members by who made it, and each message. */
async function logSeenBy(deps: TestDeps, viewer: AuthContext, roomId: string) {
  const page = await listRoomEvents(deps, viewer, { roomId, limit: 50 });
  if (!page.ok) throw new Error(page.error.code);
  return page.value.events.map((event) => {
    // The system writes only the state of runs (#18), and nobody dismisses a run (#20) nor decides an approval (#386):
    // this test asks for none of them.
    if (
      event.author.type !== "user" ||
      event.type === "run.state_changed" ||
      event.type === "run.dismissed" ||
      event.type === "reaction.changed" ||
      event.type === "approval.requested" ||
      event.type === "approval.approved" ||
      event.type === "approval.declined" ||
      event.type === "approval.expired" ||
      event.type === "action.finished" ||
      event.type === "approval.cancelled" ||
      // #439: nor archives the Room.
      event.type === "room.archived" ||
      event.type === "room.restored"
    ) {
      throw new Error(`unexpected ${event.type}`);
    }
    const authorId = event.author.id;
    return event.type === "message.posted"
      ? `message by ${authorId === viewer.userId ? "viewer" : authorId}: ${event.payload.text}`
      : event.type === "room.renamed"
        ? `room.renamed ${event.payload.name}`
        : `${event.type} ${"name" in event.payload ? event.payload.name : ""} by ${"userId" in event.payload && authorId === event.payload.userId ? "themself" : "another"}`;
  });
}

/** The Access log as an Owner reads it, without the ids the test does not know beforehand. */
async function accessLog(deps: TestDeps, owner: AuthContext, filter: { roomId?: string; userId?: string } = {}) {
  const log = await listAccessLog(deps, owner, filter);
  if (!log.ok) throw new Error(log.error.code);
  return log.value.entries.map(
    (entry) => `${entry.ownerName} opened ${entry.roomName} at ${entry.openedAt.toISOString()}`,
  );
}

// fails if: an Owner reads a Room they are not in without the opening being recorded, or cannot read it at all
it("an Owner who is not in the Room opens it and an owner.room_opened entry is recorded", async () => {
  const deps = makeTestDeps({ clock: movableClock("2026-10-16T10:00:00.000Z") });
  const { olga, roomId } = await scenario(deps);

  const opened = await getRoom(deps, olga, roomId);

  expect(opened.ok && opened.value.name).toBe("Product launch");
  expect(await accessLog(deps, olga)).toEqual(["Olga opened Product launch at 2026-10-16T10:00:00.000Z"]);
});

// fails if: reconnecting, reloading or paging the history inside the window records the opening again, or an opening
// after the window is not recorded
it("readings inside the window are one opening, and a reading after it is another", async () => {
  const clock = movableClock("2026-10-16T10:00:00.000Z");
  const deps = makeTestDeps({ clock, ownerOpeningWindowMs: 30 * 60_000 });
  const { olga, roomId } = await scenario(deps);

  await getRoom(deps, olga, roomId);
  clock.advance(60_000);
  await listRoomEvents(deps, olga, { roomId, limit: 50 });
  await getRoom(deps, olga, roomId);
  clock.advance(30 * 60_000);
  await getRoom(deps, olga, roomId);

  expect(await accessLog(deps, olga)).toEqual([
    "Olga opened Product launch at 2026-10-16T10:31:00.000Z",
    "Olga opened Product launch at 2026-10-16T10:00:00.000Z",
  ]);
});

// fails if: two readings at the same moment both record the opening
it("five simultaneous readings of the Room by the same Owner record one opening", async () => {
  const deps = makeTestDeps({ clock: movableClock("2026-10-16T10:00:00.000Z") });
  const { olga, roomId } = await scenario(deps);

  // A test connection blocks every insert in the log of audit, not its reads: each reading is past its look at the last
  // opening when Postgres shows the five waiting, and they meet at the insert instead of by luck of the scheduler.
  const holder = await testWorker().db.$client.connect();
  let readings: Awaited<ReturnType<typeof getRoom>>[];
  try {
    await holder.query("begin");
    await holder.query("lock table audit_entry in exclusive mode");
    const pending = Promise.all(Array.from({ length: 5 }, () => getRoom(deps, olga, roomId)));
    await expect.poll(lockWaiters, { timeout: 5_000, interval: 10 }).toBe(5);
    await holder.query("commit");
    readings = await pending;
  } finally {
    holder.release();
  }

  expect(readings.filter((reading) => !reading.ok)).toEqual([]);
  expect(await accessLog(deps, olga)).toEqual(["Olga opened Product launch at 2026-10-16T10:00:00.000Z"]);
});

// fails if: a member of the Room, even an Owner who is one, has their openings recorded
it("a member of the Room opening it records nothing, even when they are an Owner", async () => {
  const deps = makeTestDeps();
  const { ada, olga, roomId } = await scenario(deps);

  expect((await getRoom(deps, ada, roomId)).ok).toBe(true);

  expect(await accessLog(deps, olga)).toEqual([]);
});

// fails if: a member of the workspace reads a Room they are not in, or the refusal differs from a missing Room
it("a member of the workspace who is not in the Room gets room_not_found, as for a Room that does not exist", async () => {
  const deps = makeTestDeps();
  const { olga, bea, roomId } = await scenario(deps);

  const opened = await getRoom(deps, bea, roomId);
  const missing = await getRoom(deps, bea, "0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4");
  const page = await listRoomEvents(deps, bea, { roomId, limit: 50 });

  expect([opened, page, missing].map((result) => (result.ok ? "ok" : result.error.code))).toEqual([
    "room_not_found",
    "room_not_found",
    "room_not_found",
  ]);
  expect(await accessLog(deps, olga)).toEqual([]);
});

// fails if: an Owner of another workspace reads the Room
it("an Owner of another workspace gets room_not_found", async () => {
  const deps = makeTestDeps();
  const { roomId } = await scenario(deps);
  const otherSession = await signIn(deps, "google", { subject: "google-zoe", email: "zoe@globex.test", name: "Zoe" });
  const viewer = await resolveViewer(deps, otherSession);
  if (!viewer) throw new Error("no viewer after signing in");
  const other = await createWorkspaceWithDefaultRoom(deps, viewer, { name: "Globex" });
  if (!other.ok) throw new Error(other.error.code);
  const zoe = await authOf(deps, otherSession);

  const opened = await getRoom(deps, zoe, roomId);

  expect(opened.ok ? "ok" : opened.error.code).toBe("room_not_found");
  expect(await accessLog(deps, zoe)).toEqual([]);
});

// fails if: an Owner who reads the Room shows among its members
it("an Owner reading the Room is not among its members", async () => {
  const deps = makeTestDeps();
  const { olga, roomId } = await scenario(deps);

  const opened = await getRoom(deps, olga, roomId);

  expect(opened.ok && opened.value.members.map((member) => `${member.name}:${member.role}`)).toEqual(["Ada:admin"]);
});

// fails if: an Owner who only reads the Room writes in it, or the refusal hides that they see it
it("an Owner who is not in the Room is refused a message with not_a_member, and nothing is written", async () => {
  const deps = makeTestDeps();
  const { ada, olga, roomId } = await scenario(deps);

  const posted = await postMessage(deps, olga, {
    roomId,
    eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000001",
    text: "hello",
  });

  expect(posted.ok ? "ok" : posted.error.code).toBe("not_a_member");
  const page = await listRoomEvents(deps, ada, { roomId, limit: 50 });
  expect(page.ok && page.value.events).toEqual([]);
});

// fails if: the role the session started with keeps the reading after the Owner is demoted
it("an Owner demoted to member stops reading the Room at once, even with the auth of before", async () => {
  const deps = makeTestDeps();
  const { ada, olga, roomId } = await scenario(deps);
  expect((await getRoom(deps, olga, roomId)).ok).toBe(true);

  const demoted = await changeWorkspaceRole(deps, ada, { userId: olga.userId, role: "member" });
  expect(demoted.ok).toBe(true);

  const opened = await getRoom(deps, olga, roomId);
  expect(opened.ok ? "ok" : opened.error.code).toBe("room_not_found");
});

// fails if: a member, even an admin of a Room, reads the Access log
it("the Access log is refused to a member of the workspace, even an admin of the Room", async () => {
  const deps = makeTestDeps();
  const { olga, bea, roomId } = await scenario(deps);
  await getRoom(deps, olga, roomId);
  const bebRoom = await createRoom(deps, bea, { name: "Bea's Room" });
  expect(bebRoom.ok).toBe(true);

  const log = await listAccessLog(deps, bea, {});

  expect(log.ok ? "ok" : log.error.code).toBe("forbidden");
});

// fails if: the filters of the Access log leave in entries of another Room or another Owner, or let in another workspace
it("the Access log filters by Room and by Owner, and shows only the workspace's entries", async () => {
  const clock = movableClock("2026-10-16T10:00:00.000Z");
  const deps = makeTestDeps({ clock });
  const { ada, olga, bea, roomId } = await scenario(deps);
  const other = await createRoom(deps, bea, { name: "Hiring" });
  if (!other.ok) throw new Error(other.error.code);
  await getRoom(deps, olga, roomId);
  clock.advance(1_000);
  await getRoom(deps, olga, other.value.id);
  clock.advance(1_000);
  await getRoom(deps, ada, other.value.id);
  const zoeSession = await signIn(deps, "google", { subject: "google-zoe", email: "zoe@globex.test", name: "Zoe" });
  const viewer = await resolveViewer(deps, zoeSession);
  if (!viewer) throw new Error("no viewer after signing in");
  const globex = await createWorkspaceWithDefaultRoom(deps, viewer, { name: "Globex" });
  if (!globex.ok) throw new Error(globex.error.code);
  const zoe = await authOf(deps, zoeSession);
  const zoeRoom = await createRoom(deps, zoe, { name: "Globex plans" });
  if (!zoeRoom.ok) throw new Error(zoeRoom.error.code);
  const ian = await person(deps, "Ian", zoe.workspaceId, "owner");
  await getRoom(deps, ian, zoeRoom.value.id);

  expect(await accessLog(deps, olga)).toEqual([
    "Ada opened Hiring at 2026-10-16T10:00:02.000Z",
    "Olga opened Hiring at 2026-10-16T10:00:01.000Z",
    "Olga opened Product launch at 2026-10-16T10:00:00.000Z",
  ]);
  expect(await accessLog(deps, olga, { roomId: other.value.id })).toEqual([
    "Ada opened Hiring at 2026-10-16T10:00:02.000Z",
    "Olga opened Hiring at 2026-10-16T10:00:01.000Z",
  ]);
  expect(await accessLog(deps, ada, { userId: olga.userId })).toEqual([
    "Olga opened Hiring at 2026-10-16T10:00:01.000Z",
    "Olga opened Product launch at 2026-10-16T10:00:00.000Z",
  ]);
  expect(await accessLog(deps, zoe)).toEqual(["Ian opened Globex plans at 2026-10-16T10:00:02.000Z"]);
});

// fails if: the filter by Owner offers only the Owners of the most recent entries, or of the entries filtered, so an
// Owner whose openings are all older cannot be chosen
it("the Access log names every Owner with an entry, even one whose openings are older than the entries shown", async () => {
  const clock = movableClock("2026-10-16T10:00:00.000Z");
  const deps = makeTestDeps({ clock });
  const { ada, olga, roomId } = await scenario(deps);
  await getRoom(deps, olga, roomId);
  const other = await createRoom(deps, olga, { name: "Hiring" });
  if (!other.ok) throw new Error(other.error.code);
  // A full tab of later openings by Ada, one a second, in one statement, as getRoom would record them. Written
  // directly because 200 calls to getRoom took this test past Vitest's limit in verify; what is under test is the
  // filter by Owner, not the recording, which the tests above cover.
  await testWorker().db.$client.query(
    `insert into audit_entry (id, workspace_id, type, actor_id, room_id, created_at)
     select gen_random_uuid(), $1, 'owner.room_opened', $2, $3, $4::timestamptz + n * interval '1 second'
     from generate_series(1, 200) as n`,
    [ada.workspaceId, ada.userId, other.value.id, "2026-10-16T10:00:00.000Z"],
  );

  const log = await listAccessLog(deps, olga, {});
  const filtered = await listAccessLog(deps, olga, { roomId: other.value.id });

  expect(log.ok && new Set(log.value.entries.map((entry) => entry.ownerName))).toEqual(new Set(["Ada"]));
  expect(log.ok && log.value.owners.map((owner) => owner.name)).toEqual(["Ada", "Olga"]);
  expect(filtered.ok && filtered.value.owners.map((owner) => owner.name)).toEqual(["Ada", "Olga"]);
  expect(await accessLog(deps, olga, { userId: olga.userId })).toEqual([
    "Olga opened Product launch at 2026-10-16T10:00:00.000Z",
  ]);
});

// fails if: "Join Room" is not one transaction of the membership and its event, the Owner is not the author, or after it
// the Owner still cannot write, is not among the members, or still has openings recorded
it("an Owner joins the Room: member.added by themself, then writes and is a member, with no more openings recorded", async () => {
  const clock = movableClock("2026-10-16T10:00:00.000Z");
  const deps = makeTestDeps({ clock });
  const { ada, olga, roomId } = await scenario(deps);
  await getRoom(deps, olga, roomId);
  clock.advance(60 * 60_000);

  const joined = await joinRoom(deps, olga, { roomId, eventId: nextEventId() }, entryAccess);
  const posted = await postMessage(deps, olga, { roomId, eventId: nextEventId(), text: "Joining in" });
  clock.advance(60 * 60_000);
  const opened = await getRoom(deps, olga, roomId);

  expect([codeOf(joined), codeOf(posted)]).toEqual(["ok", "ok"]);
  expect(await logSeenBy(deps, olga, roomId)).toEqual([
    "member.added Olga by themself",
    "message by viewer: Joining in",
  ]);
  expect(opened.ok && opened.value.members.map((member) => `${member.name}:${member.role}`)).toEqual([
    "Ada:admin",
    "Olga:member",
  ]);
  expect(await accessLog(deps, ada)).toEqual(["Olga opened Product launch at 2026-10-16T10:00:00.000Z"]);
});

// fails if: a member of the workspace adds themself to a Room, whether they see it or not
it("a member of the workspace cannot add themself to a Room", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId } = await scenario(deps);
  const beasRoom = await createRoom(deps, bea, { name: "Bea's Room" });
  if (!beasRoom.ok) throw new Error(beasRoom.error.code);

  const outside = await joinRoom(deps, bea, { roomId, eventId: nextEventId() }, entryAccess);
  const inside = await joinRoom(deps, bea, { roomId: beasRoom.value.id, eventId: nextEventId() }, entryAccess);

  expect([codeOf(outside), codeOf(inside)]).toEqual(["room_not_found", "not_owner"]);
  expect(await logSeenBy(deps, ada, roomId)).toEqual([]);
});

// fails if: an Owner already in the Room joins again, or a demoted Owner still joins with the auth of before
it("an Owner already in the Room, or demoted since the session started, is refused Join Room", async () => {
  const deps = makeTestDeps();
  const { ada, olga, roomId } = await scenario(deps);

  const again = await joinRoom(deps, ada, { roomId, eventId: nextEventId() }, entryAccess);
  const demoted = await changeWorkspaceRole(deps, ada, { userId: olga.userId, role: "member" });
  expect(demoted.ok).toBe(true);
  const stale = await joinRoom(deps, olga, { roomId, eventId: nextEventId() }, entryAccess);

  expect([codeOf(again), codeOf(stale)]).toEqual(["already_a_member", "room_not_found"]);
  expect(await logSeenBy(deps, ada, roomId)).toEqual([]);
});

// fails if: an Owner who left keeps writing, stops reading, or has their openings no longer recorded
it("an Owner who joined and left reads again without writing, and the openings are recorded again", async () => {
  const clock = movableClock("2026-10-16T10:00:00.000Z");
  const deps = makeTestDeps({ clock });
  const { ada, olga, roomId } = await scenario(deps);
  expect(codeOf(await joinRoom(deps, olga, { roomId, eventId: nextEventId() }, entryAccess))).toBe("ok");

  const left = await removeRoomMember(deps, olga, { roomId, eventId: nextEventId(), userId: olga.userId });
  clock.advance(1_000);
  const opened = await getRoom(deps, olga, roomId);
  const posted = await postMessage(deps, olga, { roomId, eventId: nextEventId(), text: "Still here?" });

  expect([codeOf(left), codeOf(opened), codeOf(posted)]).toEqual(["ok", "ok", "not_a_member"]);
  expect(await accessLog(deps, ada)).toEqual(["Olga opened Product launch at 2026-10-16T10:00:01.000Z"]);
});

// fails if: All rooms leaves out a Room the Owner is not in, shows another workspace's, or gets the admins, the count of
// members or the Owner's own membership wrong
it("All rooms lists every Room of the workspace with its admins, how many members and whether the Owner is in it", async () => {
  const clock = movableClock("2026-10-16T10:00:00.000Z");
  const deps = makeTestDeps({ clock });
  const { ada, olga, bea, roomId } = await scenario(deps);
  clock.advance(1_000);
  const hiring = await createRoom(deps, bea, { name: "Hiring" });
  if (!hiring.ok) throw new Error(hiring.error.code);
  expect(
    codeOf(await addRoomMember(deps, ada, { roomId, eventId: nextEventId(), userId: bea.userId }, entryAccess)),
  ).toBe("ok");
  clock.advance(1_000);
  const olgas = await createRoom(deps, olga, { name: "Olga's notes" });
  if (!olgas.ok) throw new Error(olgas.error.code);
  const zoeSession = await signIn(deps, "google", { subject: "google-zoe", email: "zoe@globex.test", name: "Zoe" });
  const viewer = await resolveViewer(deps, zoeSession);
  if (!viewer) throw new Error("no viewer after signing in");
  const globex = await createWorkspaceWithDefaultRoom(deps, viewer, { name: "Globex" });
  if (!globex.ok) throw new Error(globex.error.code);
  const zoe = await createRoom(deps, await authOf(deps, zoeSession), { name: "Globex plans" });
  expect(zoe.ok).toBe(true);

  const rooms = await listAllRooms(deps, olga);

  const listed = rooms.ok
    ? rooms.value.map(
        (room) =>
          `${room.name} | admins ${room.admins.map((admin) => admin.name).join(", ")} | ${room.memberCount} | ${room.isMember ? "member" : "not a member"}`,
      )
    : [];
  // The default Room (#115) is created with the workspace, at the same test time as Product launch.
  expect(listed).toContain("General | admins Ada | 1 | not a member");
  expect(listed.filter((room) => !room.startsWith("General"))).toEqual([
    "Olga's notes | admins Olga | 1 | member",
    "Hiring | admins Bea | 1 | not a member",
    "Product launch | admins Ada | 2 | not a member",
  ]);
  expect(listed).toHaveLength(4);
});

// fails if: a member of the workspace, even an admin of a Room, sees All rooms
it("All rooms is refused to a member of the workspace, even an admin of a Room", async () => {
  const deps = makeTestDeps();
  const { bea } = await scenario(deps);
  expect((await createRoom(deps, bea, { name: "Bea's Room" })).ok).toBe(true);

  expect(codeOf(await listAllRooms(deps, bea))).toBe("forbidden");
});

// fails if: an entry of the log of audit can be changed or deleted after the fact
it.each(["update audit_entry set created_at = now()", "delete from audit_entry"])(
  "the database refuses to change an entry of the log of audit: %s",
  async (statement) => {
    const deps = makeTestDeps({ clock: movableClock("2026-10-16T10:00:00.000Z") });
    const { olga, roomId } = await scenario(deps);
    await getRoom(deps, olga, roomId);

    await expect(testWorker().db.$client.query(`${statement} where room_id = $1`, [roomId])).rejects.toThrow(
      /audit_entry only receives inserts/,
    );

    expect(await accessLog(deps, olga)).toEqual(["Olga opened Product launch at 2026-10-16T10:00:00.000Z"]);
  },
);
