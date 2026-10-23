import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { testWorker } from "../../testing/worker.ts";
import { entryAccess } from "../library/index.ts";
import { addRoomMember } from "./add-room-member.ts";
import { changeMemberRole } from "./change-member-role.ts";
import { createRoom } from "./create-room.ts";
import { getRoom } from "./get-room.ts";
import { listRoomEvents } from "./list-room-events.ts";
import { postMessage } from "./post-message.ts";
import { removeRoomMember } from "./remove-room-member.ts";
import { renameRoom } from "./rename-room.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

let eventCounter = 0;
const nextEventId = () => {
  eventCounter += 1;
  return `0199e5c2-7f3a-7b4c-8d5e-${eventCounter.toString().padStart(12, "0")}`;
};

/** Ada's workspace and Room, with Bea and Cy in the workspace but not in the Room yet. */
async function scenario(deps: TestDeps) {
  const ada = (await ownerOfNewWorkspace(deps, { subject: "google-ada", email: "ada@acme.test", name: "Ada" })).auth;
  const room = await createRoom(deps, ada, { name: "Product launch" });
  if (!room.ok) throw new Error(room.error.code);
  const bea = await person(deps, "Bea", ada.workspaceId);
  const cy = await person(deps, "Cy", ada.workspaceId);
  return { ada, bea, cy, roomId: room.value.id };
}

async function person(deps: TestDeps, name: string, workspaceId: string): Promise<AuthContext> {
  const lower = name.toLowerCase();
  return (
    await personIn(deps, workspaceId, { subject: `google-${lower}`, email: `${lower}@acme.test`, name }, "member")
  ).auth;
}

const add = (deps: TestDeps, actor: AuthContext, roomId: string, target: AuthContext) =>
  addRoomMember(deps, actor, { roomId, eventId: nextEventId(), userId: target.userId }, entryAccess);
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
 * Runs `resend` while a test connection holds the Room's row lock, waits until Postgres shows it waiting on that
 * lock, and only then removes `userId` from the Room and lets the lock go: the removal commits between the reads
 * outside the transaction and the ones under the lock, every time.
 */
async function removedWhileWaitingForTheRoomLock<T>(roomId: string, userId: string, resend: () => Promise<T>) {
  const holder = await testWorker().db.$client.connect();
  let pending: Promise<T>;
  try {
    await holder.query("begin");
    await holder.query("select id from room where id = $1 for update", [roomId]);
    pending = resend();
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
      .toBe(1);
    // A removal that commits while the resend waits; the test holds the lock, so it writes the row itself.
    await holder.query(
      "update room_member set status = 'removed', removed_at = now() where room_id = $1 and user_id = $2",
      [roomId, userId],
    );
    await holder.query("commit");
  } finally {
    holder.release();
  }
  return pending;
}

/** Every write to the log of the Room, sent with a given eventId by `actor`; the target is Cy where there is one. */
const everyWrite = (deps: TestDeps, actor: AuthContext, roomId: string, eventId: string, cy: AuthContext) => ({
  post: () => postMessage(deps, actor, { roomId, eventId, text: "Hello" }),
  add: () => addRoomMember(deps, actor, { roomId, eventId, userId: cy.userId }, entryAccess),
  promote: () => changeMemberRole(deps, actor, { roomId, eventId, userId: cy.userId, role: "admin" }),
  demote: () => changeMemberRole(deps, actor, { roomId, eventId, userId: cy.userId, role: "member" }),
  remove: () => removeRoomMember(deps, actor, { roomId, eventId, userId: actor.userId }),
  rename: () => renameRoom(deps, actor, { roomId, eventId, name: "Renamed" }),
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
    rename: codeOf(await writes.rename()),
  };

  expect(answers).toEqual({
    post: "room_not_found",
    add: "room_not_found",
    promote: "room_not_found",
    demote: "room_not_found",
    remove: "room_not_found",
    rename: "room_not_found",
  });
  expect(await eventCount(deps, ada, roomId)).toBe(3);
});

// fails if: a write returns the stored event of another type or of another person for a resent eventId (#162)
it("a member who resends the eventId of another type of event, or of another person, gets a conflict without the event", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cy, roomId } = await scenario(deps);
  const added = nextEventId();
  expect(codeOf(await addRoomMember(deps, ada, { roomId, eventId: added, userId: bea.userId }, entryAccess))).toBe(
    "ok",
  );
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
    // A rename by the Room's admin, with her own message and with Bea's.
    await everyWrite(deps, ada, roomId, adaMessage, cy).rename(),
    await everyWrite(deps, ada, roomId, beaMessage, cy).rename(),
  ];

  expect(answers).toEqual(Array.from({ length: 8 }, () => ({ ok: false, error: { code: "event_id_conflict" } })));
  // Permission comes first: a member who may not add people is told so, whatever the eventId.
  expect(codeOf(await everyWrite(deps, bea, roomId, beaMessage, cy).add())).toBe("not_room_admin");
  expect(await eventCount(deps, ada, roomId)).toBe(3);
  expect(await membersSeenBy(deps, ada, roomId)).toEqual(["Ada:admin", "Bea:member"]);
});

// fails if: a rename returns another admin's stored rename for a resent eventId (#162)
it("an admin who resends the eventId of another admin's rename gets a conflict, and the name stays", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId } = await scenario(deps);
  expect(codeOf(await add(deps, ada, roomId, bea))).toBe("ok");
  expect(
    codeOf(await changeMemberRole(deps, ada, { roomId, eventId: nextEventId(), userId: bea.userId, role: "admin" })),
  ).toBe("ok");
  const renamed = nextEventId();
  expect(codeOf(await renameRoom(deps, ada, { roomId, eventId: renamed, name: "Launch week" }))).toBe("ok");

  const resent = await renameRoom(deps, bea, { roomId, eventId: renamed, name: "Bea's Room" });

  expect(resent).toEqual({ ok: false, error: { code: "event_id_conflict" } });
  expect(await eventCount(deps, ada, roomId)).toBe(3);
  const room = await getRoom(deps, bea, roomId);
  expect(room.ok && room.value.name).toBe("Launch week");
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

  const resend = await removedWhileWaitingForTheRoomLock(roomId, bea.userId, () => postMessage(deps, bea, message));

  expect(resend).toEqual({ ok: false, error: { code: "room_not_found" } });
});

// fails if: a change of members reads the access only before the Room's lock, so an admin removed while their resend
// of member.added waits for it still gets the stored event back (#162)
it("an admin removed while their resend of an addition waits for the Room's lock gets room_not_found, not the event", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cy, roomId } = await scenario(deps);
  expect(codeOf(await add(deps, ada, roomId, bea))).toBe("ok");
  expect(
    codeOf(await changeMemberRole(deps, ada, { roomId, eventId: nextEventId(), userId: bea.userId, role: "admin" })),
  ).toBe("ok");
  const addition = { roomId, eventId: nextEventId(), userId: cy.userId };
  expect(codeOf(await addRoomMember(deps, bea, addition, entryAccess))).toBe("ok");

  const resend = await removedWhileWaitingForTheRoomLock(roomId, bea.userId, () =>
    addRoomMember(deps, bea, addition, entryAccess),
  );

  expect(resend).toEqual({ ok: false, error: { code: "room_not_found" } });
});
