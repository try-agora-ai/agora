import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { joinRoom } from "../../testing/join-room.ts";
import { holdingWorkspace, lockWaiters, startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { testWorker } from "../../testing/worker.ts";
import { createRoom, getRoom, listRoomEvents, listRooms, removeFromWorkspace } from "../rooms/index.ts";
import { changeWorkspaceRole } from "./change-workspace-role.ts";
import { listMembers } from "./list-members.ts";
import { resolveViewer } from "./resolve-viewer.ts";

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };
const alan = { subject: "google-alan", email: "alan@acme.test", name: "Alan" };
const edsger = { subject: "google-edsger", email: "edsger@acme.test", name: "Edsger" };

const namesIn = async (deps: ReturnType<typeof makeTestDeps>, auth: Parameters<typeof listMembers>[1]) => {
  const result = await listMembers(deps, auth);
  return result.ok ? result.value.members.map((member) => member.name) : result.error.code;
};

// fails if: a removed person keeps a working session, or stays in the list of people
it("a removed member is signed out on the next request and leaves the list of people", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");

  const result = await removeFromWorkspace(deps, owner.auth, { userId: member.auth.userId });

  expect(result).toEqual({ ok: true, value: null });
  expect(await resolveViewer(deps, member.headers)).toBeNull();
  expect(await namesIn(deps, owner.auth)).toEqual(["Ada"]);
  expect(deps.logger.lines).toContainEqual(
    expect.objectContaining({
      msg: "audit",
      action: "member.removed",
      actorId: `user_${owner.auth.userId}`,
      subjectId: `user_${member.auth.userId}`,
      at: "2026-01-01T00:00:00.000Z",
    }),
  );
});

/**
 * How the person's memberships are stored. No use case reads a removed person (every read takes the active
 * ones), so the test reads the tables.
 */
async function storedMemberships(userId: string) {
  const read = async (table: "workspace_member" | "room_member") =>
    (await testWorker().db.$client.query(`select status, removed_at from ${table} where user_id = $1`, [userId])).rows;
  return { workspace: await read("workspace_member"), rooms: await read("room_member") };
}

// fails if: removing a person deletes their workspace membership or their Room memberships instead of marking
// them removed, with the date
it("a removed person's memberships stay, marked removed with the date", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");
  const room = await createRoom(deps, owner.auth, { name: "Planning" });
  if (!room.ok) throw new Error(room.error.code);
  await joinRoom(deps, member.headers, room.value.id);

  const result = await removeFromWorkspace(deps, owner.auth, { userId: member.auth.userId });

  expect(result).toEqual({ ok: true, value: null });
  const removedAt = new Date("2026-01-01T00:00:00.000Z");
  expect(await storedMemberships(member.auth.userId)).toEqual({
    workspace: [{ status: "removed", removed_at: removedAt }],
    rooms: [{ status: "removed", removed_at: removedAt }],
  });
  expect(await roomAsSeenBy(deps, owner.auth, room.value.id)).toEqual({
    members: ["Ada:admin"],
    events: [`member.removed:Grace:${owner.auth.userId}`],
  });
});

// fails if: removing someone already removed succeeds again
it("removing a person who was already removed gets member_not_found", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");
  await removeFromWorkspace(deps, owner.auth, { userId: member.auth.userId });

  const again = await removeFromWorkspace(deps, owner.auth, { userId: member.auth.userId });

  expect(again).toEqual({ ok: false, error: { code: "member_not_found" } });
});

// fails if: the database refuses to remove a person who belongs to a Room of the workspace
it("a member who created a Room can be removed, and leaves the Room with the workspace", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");
  const room = await createRoom(deps, member.auth, { name: "Planning" });
  expect(room.ok).toBe(true);

  const result = await removeFromWorkspace(deps, owner.auth, { userId: member.auth.userId });

  expect(result).toEqual({ ok: true, value: null });
  expect(await listRooms(deps, member.auth)).toEqual([]);
});

// fails if: the only Owner can remove themselves and leave the workspace without an Owner
it("removing the only Owner is refused with last_owner, and their session keeps working", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);

  const result = await removeFromWorkspace(deps, owner.auth, { userId: owner.auth.userId });

  expect(result).toEqual({ ok: false, error: { code: "last_owner" } });
  expect((await resolveViewer(deps, owner.headers))?.auth).toEqual(owner.auth);
});

// fails if: an Owner marked removed still counts as an Owner, so the last active one can leave
it("after another Owner is removed, the remaining Owner removing themselves is refused with last_owner", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const other = await personIn(deps, owner.auth.workspaceId, grace, "owner");
  expect(await removeFromWorkspace(deps, owner.auth, { userId: other.auth.userId })).toEqual({ ok: true, value: null });

  const result = await removeFromWorkspace(deps, owner.auth, { userId: owner.auth.userId });

  expect(result).toEqual({ ok: false, error: { code: "last_owner" } });
  expect(await namesIn(deps, owner.auth)).toEqual(["Ada"]);
});

// fails if: a member removes someone, or an Owner of another workspace reaches a person of this one
it("a member gets forbidden and an Owner of another workspace gets member_not_found; nobody leaves", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");
  const outsider = await ownerOfNewWorkspace(deps, linus, "Globex");

  const byMember = await removeFromWorkspace(deps, member.auth, { userId: owner.auth.userId });
  const byOutsider = await removeFromWorkspace(deps, outsider.auth, { userId: member.auth.userId });

  expect(byMember).toEqual({ ok: false, error: { code: "forbidden" } });
  expect(byOutsider).toEqual({ ok: false, error: { code: "member_not_found" } });
  expect(await namesIn(deps, owner.auth)).toEqual(["Ada", "Grace"]);
});

/** The Room's members as `name:role` and its log as `type:name:author`, as `reader` sees them. */
async function roomAsSeenBy(
  deps: ReturnType<typeof makeTestDeps>,
  reader: Parameters<typeof getRoom>[1],
  roomId: string,
) {
  const room = await getRoom(deps, reader, roomId);
  const log = await listRoomEvents(deps, reader, { roomId, limit: 50 });
  if (!room.ok || !log.ok) return "room_not_found";
  return {
    members: room.value.members.map((member) => `${member.name}:${member.role}`),
    events: log.value.events.map((event) =>
      event.type === "message.posted"
        ? event.type
        : `${event.type}:${"name" in event.payload && event.payload.name}:${"id" in event.author && event.author.id}`,
    ),
  };
}

// fails if: removing the only admin of a Room from the workspace leaves the Room without an admin, promotes
// someone other than the oldest member, or the change does not reach the log of the Room
it("removing the only admin of a Room makes its oldest member admin, with member.removed and member.promoted", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const creator = await personIn(deps, owner.auth.workspaceId, grace, "member");
  const older = await personIn(deps, owner.auth.workspaceId, alan, "member");
  const newer = await personIn(deps, owner.auth.workspaceId, edsger, "member");
  const room = await createRoom(deps, creator.auth, { name: "Planning" });
  if (!room.ok) throw new Error(room.error.code);
  await joinRoom(deps, older.headers, room.value.id);
  await joinRoom(deps, newer.headers, room.value.id);

  const result = await removeFromWorkspace(deps, owner.auth, { userId: creator.auth.userId });

  expect(result).toEqual({ ok: true, value: null });
  expect(await roomAsSeenBy(deps, newer.auth, room.value.id)).toEqual({
    members: ["Alan:admin", "Edsger:member"],
    events: [`member.removed:Grace:${owner.auth.userId}`, `member.promoted:Alan:${owner.auth.userId}`],
  });
});

// fails if: a Room left with nobody after the removal has no admin, instead of the Owner who removed the person, or
// the log promotes the Owner without first adding them
it("removing the only person of a Room adds the Owner who removed them, then makes them its admin", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");
  const room = await createRoom(deps, member.auth, { name: "Planning" });
  if (!room.ok) throw new Error(room.error.code);

  const result = await removeFromWorkspace(deps, owner.auth, { userId: member.auth.userId });

  expect(result).toEqual({ ok: true, value: null });
  expect(await roomAsSeenBy(deps, owner.auth, room.value.id)).toEqual({
    members: ["Ada:admin"],
    events: [
      `member.removed:Grace:${owner.auth.userId}`,
      `member.added:Ada:${owner.auth.userId}`,
      `member.promoted:Ada:${owner.auth.userId}`,
    ],
  });
});

// fails if: an Owner who removes themselves leaves a Room of theirs with nobody, or hands it to an Owner other than
// the oldest who stays
it("an Owner removing themselves hands a Room they were alone in to the oldest Owner who stays", async () => {
  const deps = makeTestDeps();
  const leaving = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, leaving.auth.workspaceId, edsger, "member");
  const oldest = await personIn(deps, leaving.auth.workspaceId, grace, "owner");
  await personIn(deps, leaving.auth.workspaceId, alan, "owner");
  const room = await createRoom(deps, leaving.auth, { name: "Planning" });
  if (!room.ok) throw new Error(room.error.code);

  const result = await removeFromWorkspace(deps, leaving.auth, { userId: leaving.auth.userId });

  expect(result).toEqual({ ok: true, value: null });
  expect(await roomAsSeenBy(deps, oldest.auth, room.value.id)).toEqual({
    members: ["Grace:admin"],
    events: [
      `member.removed:Ada:${leaving.auth.userId}`,
      `member.added:Grace:${leaving.auth.userId}`,
      `member.promoted:Grace:${leaving.auth.userId}`,
    ],
  });
  expect(await listRooms(deps, member.auth)).toEqual([]);
});

// fails if: the Room's events and new admin are written outside the transaction of the removal, so a removal the
// database refuses still changes the Room
it("a removal refused with last_owner leaves the Room's members and log as they were", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");
  const room = await createRoom(deps, owner.auth, { name: "Planning" });
  if (!room.ok) throw new Error(room.error.code);
  await joinRoom(deps, member.headers, room.value.id);

  const result = await removeFromWorkspace(deps, owner.auth, { userId: owner.auth.userId });

  expect(result).toEqual({ ok: false, error: { code: "last_owner" } });
  expect(await roomAsSeenBy(deps, owner.auth, room.value.id)).toEqual({
    members: ["Ada:admin", "Grace:member"],
    events: [],
  });
});

// fails if: a removal lists the person's Rooms before the removals of the workspace take turns, so a Room handed to
// them by another removal in the meantime stays with a person who is no longer in the workspace (review of #132)
it("an Owner leaving while another hands them a Room: the Room goes to the Owner who stays", async () => {
  const deps = makeTestDeps();
  const first = await ownerOfNewWorkspace(deps, ada);
  const second = await personIn(deps, first.auth.workspaceId, grace, "owner");
  const staying = await personIn(deps, first.auth.workspaceId, alan, "owner");
  const firstRoom = await createRoom(deps, first.auth, { name: "First" });
  const secondRoom = await createRoom(deps, second.auth, { name: "Second" });
  if (!firstRoom.ok || !secondRoom.ok) throw new Error("a Room was not created");

  // The barrier: a test connection holds the first Owner's Room, so their removal stops at it, after anything it
  // read before locking the Room.
  const holder = await testWorker().db.$client.connect();
  let results: Awaited<ReturnType<typeof removeFromWorkspace>>[];
  try {
    await holder.query("begin");
    await holder.query("select id from room where id = $1 for update", [firstRoom.value.id]);
    const firstLeaving = removeFromWorkspace(deps, first.auth, { userId: first.auth.userId });
    await expect.poll(lockWaiters, { timeout: 5_000, interval: 10 }).toBe(1);
    // The second Owner leaves meanwhile: either it finishes, or it waits for the first removal to end.
    let secondDone = false;
    const secondLeaving = removeFromWorkspace(deps, second.auth, { userId: second.auth.userId }).finally(() => {
      secondDone = true;
    });
    await expect
      .poll(async () => secondDone || (await lockWaiters()) === 2, { timeout: 5_000, interval: 10 })
      .toBe(true);
    await holder.query("commit");
    results = await Promise.all([firstLeaving, secondLeaving]);
  } finally {
    holder.release();
  }

  expect(results).toEqual([
    { ok: true, value: null },
    { ok: true, value: null },
  ]);
  expect((await listRooms(deps, staying.auth)).map((room) => room.name).sort()).toEqual(["First", "General", "Second"]);
  expect(await roomAsSeenBy(deps, staying.auth, secondRoom.value.id)).toMatchObject({ members: ["Alan:admin"] });
});

// fails if: the removal decides with the role the Owner had when the request started, so an Owner demoted while
// their removal waits for the workspace still removes someone (#153)
it("an Owner demoted while their removal of a member waits for the workspace gets forbidden, and nobody leaves", async () => {
  const deps = makeTestDeps();
  const demoted = await ownerOfNewWorkspace(deps, ada);
  const demoter = await personIn(deps, demoted.auth.workspaceId, grace, "owner");
  const member = await personIn(deps, demoted.auth.workspaceId, alan, "member");

  // The barrier: a test connection holds the workspace row; the demotion queues at it first, the removal second,
  // so the removal takes the row after the demotion committed.
  const [demoting, removing] = await holdingWorkspace(demoted.auth.workspaceId, async () => {
    const { pending: demoting } = await startAndWait(1, () =>
      changeWorkspaceRole(deps, demoter.auth, { userId: demoted.auth.userId, role: "member" }),
    );
    const { pending: removing } = await startAndWait(2, () =>
      removeFromWorkspace(deps, demoted.auth, { userId: member.auth.userId }),
    );
    return [demoting, removing];
  });

  expect((await demoting).ok).toBe(true);
  expect(await removing).toEqual({ ok: false, error: { code: "forbidden" } });
  expect(await namesIn(deps, demoter.auth)).toEqual(["Ada", "Grace", "Alan"]);
  expect(await resolveViewer(deps, member.headers)).not.toBeNull();
});

// fails if: the role read after the lock includes the Owner's row marked removed (ADR-0024), so an Owner removed
// while their removal waits for the workspace still removes someone (#153)
it("an Owner removed while their removal of a member waits for the workspace gets forbidden, and nobody else leaves", async () => {
  const deps = makeTestDeps();
  const removed = await ownerOfNewWorkspace(deps, ada);
  const remover = await personIn(deps, removed.auth.workspaceId, grace, "owner");
  const member = await personIn(deps, removed.auth.workspaceId, alan, "member");

  // The barrier: a test connection holds the workspace row; the Owner's removal queues at it first, their own
  // removal of the member second, so the second takes the row after the first committed.
  const [removingOwner, removingMember] = await holdingWorkspace(removed.auth.workspaceId, async () => {
    const { pending: removingOwner } = await startAndWait(1, () =>
      removeFromWorkspace(deps, remover.auth, { userId: removed.auth.userId }),
    );
    const { pending: removingMember } = await startAndWait(2, () =>
      removeFromWorkspace(deps, removed.auth, { userId: member.auth.userId }),
    );
    return [removingOwner, removingMember];
  });

  expect(await removingOwner).toEqual({ ok: true, value: null });
  expect(await removingMember).toEqual({ ok: false, error: { code: "forbidden" } });
  expect(await namesIn(deps, remover.auth)).toEqual(["Grace", "Alan"]);
  expect(await resolveViewer(deps, member.headers)).not.toBeNull();
});
