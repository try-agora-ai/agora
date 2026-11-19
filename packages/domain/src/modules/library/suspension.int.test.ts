import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { agentBringingIn } from "../../testing/library.ts";
import { holdingPerson, holdingRoom, startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { ATLAS, mentionOf } from "../../testing/runs.ts";
import { testWorker } from "../../testing/worker.ts";
import { createAgent } from "../agents/index.ts";
import {
  addRoomAgent,
  addRoomMember,
  changeMemberRole,
  createRoom,
  followMentions,
  followRoom,
  getRoom,
  listRoomEvents,
  listRooms,
  lockRoom,
  postMessage,
  removeRoomMember,
  renameRoom,
} from "../rooms/index.ts";
import { changeRunState, postRunReply, queueRuns } from "../runs/index.ts";
import { createCollection } from "./create-collection.ts";
import { entryAccess, findEntryRequirement } from "./entry-requirement.ts";
import { grantAccess } from "./grant-access.ts";
import { listCitationStates } from "./list-citation-states.ts";
import { openCitedFile } from "./open-cited-file.ts";
import { revokeAccess } from "./revoke-access.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const cal = { subject: "google-cal", email: "cal@acme.test", name: "Cal" };

const codeOf = (result: { ok: boolean; error?: { code: string } }) => (result.ok ? "ok" : result.error?.code);

// A failed query reaches a test wrapped by Drizzle, with Postgres's error, and its code, as the cause.
const pgCode = (reason: unknown) =>
  reason instanceof Error && reason.cause instanceof Object && "code" in reason.cause
    ? reason.cause.code
    : String(reason);

async function grant(deps: TestDeps, owner: AuthContext, collectionId: string, person: AuthContext) {
  const granted = await grantAccess(deps, owner, { collectionId, userId: person.userId });
  if (!granted.ok) throw new Error(granted.error.code);
}

async function revoke(deps: TestDeps, owner: AuthContext, collectionId: string, person: AuthContext) {
  const revoked = await revokeAccess(deps, owner, { collectionId, userId: person.userId });
  if (!revoked.ok) throw new Error(revoked.error.code);
}

async function newCollection(deps: TestDeps, owner: AuthContext, name: string) {
  const created = await createCollection(deps, owner, { name, items: [] });
  if (!created.ok) throw new Error(created.error.code);
  return created.value.id;
}

async function newRoom(deps: TestDeps, admin: AuthContext, name: string, members: AuthContext[]) {
  const room = await createRoom(deps, admin, { name });
  if (!room.ok) throw new Error(room.error.code);
  for (const member of members) {
    const added = await addRoomMember(
      deps,
      admin,
      { roomId: room.value.id, eventId: randomUUID(), userId: member.userId },
      entryAccess,
    );
    if (!added.ok) throw new Error(added.error.code);
  }
  return room.value.id;
}

/** ADR-0082: the Room requires `collectionId` once an agent that knows it enters. */
async function link(deps: TestDeps, admin: AuthContext, roomId: string, collectionId: string) {
  const { added } = await agentBringingIn(deps, admin, roomId, [collectionId]);
  if (!added.ok) throw new Error(added.error.code);
}

/**
 * Ada owns the workspace and made the Collection Sales playbook; Bea and Cal, members of the workspace, both hold a
 * grant to it. Bea is the admin of Launch, Cal a member of it, and the Collection is linked to Launch.
 */
async function scenario(deps: TestDeps) {
  const owner = await ownerOfNewWorkspace(deps, ada);
  const admin = await personIn(deps, owner.auth.workspaceId, bea, "member");
  const member = await personIn(deps, owner.auth.workspaceId, cal, "member");
  const collectionId = await newCollection(deps, owner.auth, "Sales playbook");
  await grant(deps, owner.auth, collectionId, admin.auth);
  await grant(deps, owner.auth, collectionId, member.auth);
  const roomId = await newRoom(deps, admin.auth, "Launch", [member.auth]);
  await link(deps, admin.auth, roomId, collectionId);
  return { ada: owner.auth, bea: admin.auth, cal: member.auth, roomId, collectionId };
}

async function eventsOf(deps: TestDeps, viewer: AuthContext, roomId: string) {
  const page = await listRoomEvents(deps, viewer, { roomId, limit: 50 });
  if (!page.ok) throw new Error(page.error.code);
  return page.value.events;
}

// fails if: a member who loses their grant to a Collection the Room requires goes on reading the Room (D14)
it("a member whose grant is revoked stops reading the Room", async () => {
  const deps = makeTestDeps();
  const { ada, cal, roomId, collectionId } = await scenario(deps);
  await revoke(deps, ada, collectionId, cal);

  expect(codeOf(await listRoomEvents(deps, cal, { roomId, limit: 50 }))).toBe("room_not_found");
});

const adminLines = (events: Awaited<ReturnType<typeof eventsOf>>) =>
  events.flatMap((event) =>
    event.type === "member.suspended" || event.type === "member.reinstated"
      ? [{ type: event.type, author: event.author, payload: event.payload }]
      : [],
  );

// fails if: the revoke does not suspend the member in every Room whose entry requirement includes the Collection, or
// writes no `member.suspended` there, or touches a Room that does not ask for the Collection
it("a revoke suspends the member, with member.suspended, in every Room that requires the Collection and no other", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, roomId, collectionId } = await scenario(deps);
  const second = await newRoom(deps, bea, "Pricing", [cal]);
  await link(deps, bea, second, collectionId);
  const unrelated = await newRoom(deps, bea, "Lunch", [cal]);

  expect(await revokeAccess(deps, ada, { collectionId, userId: cal.userId })).toEqual({
    ok: true,
    value: { revoked: true, suspended: 2 },
  });

  const line = {
    type: "member.suspended",
    author: { type: "user", id: ada.userId },
    payload: { userId: cal.userId, name: "Cal", collections: [{ collectionId, name: "Sales playbook" }] },
  };
  expect(adminLines(await eventsOf(deps, bea, roomId))).toEqual([line]);
  expect(adminLines(await eventsOf(deps, bea, second))).toEqual([line]);
  expect(adminLines(await eventsOf(deps, bea, unrelated))).toEqual([]);
  expect(codeOf(await listRoomEvents(deps, cal, { roomId: second, limit: 50 }))).toBe("room_not_found");
  expect(codeOf(await listRoomEvents(deps, cal, { roomId: unrelated, limit: 50 }))).toBe("ok");
});

// fails if: a suspended person can still open the Room, read a page of its log, ask for its citations or open a file
// cited in it, or learns anything other than a Room that does not exist
it("a suspended member gets room_not_found opening the Room, a page, the citations or a cited file", async () => {
  const deps = makeTestDeps();
  const { ada, cal, roomId, collectionId } = await scenario(deps);
  await revoke(deps, ada, collectionId, cal);

  expect(codeOf(await getRoom(deps, cal, roomId))).toBe("room_not_found");
  expect(codeOf(await listRoomEvents(deps, cal, { roomId, limit: 50 }))).toBe("room_not_found");
  expect(codeOf(await listCitationStates(deps, cal, { roomId, seqs: [1] }))).toBe("room_not_found");
  expect(codeOf(await openCitedFile(deps, cal, { roomId, seq: 1, number: 1 }))).toBe("room_not_found");
});

// fails if: a message can mention a suspended member, or the suspended member hears `room.mentioned` for it
it("a mention of a suspended member is refused, and they hear no mention", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, roomId, collectionId } = await scenario(deps);
  await revoke(deps, ada, collectionId, cal);
  const heard: string[] = [];
  const stop = await followMentions(deps, cal, (mentioned) => heard.push(mentioned));
  try {
    const text = "@Cal look";
    const mention = { type: "user" as const, id: cal.userId };
    const posted = await postMessage(deps, bea, {
      roomId,
      eventId: randomUUID(),
      text,
      mentions: [mention],
      mentionSpans: [{ ...mention, start: 0, end: 4 }],
    });
    expect(posted).toEqual({ ok: false, error: { code: "mention_not_available", mention } });
    // A message Bea may post goes through, and is announced: had Cal's mention gone out, it would be heard by now.
    const plain = await postMessage(deps, bea, { roomId, eventId: randomUUID(), text: "look" });
    expect(codeOf(plain)).toBe("ok");
  } finally {
    await stop();
  }
  expect(heard).toEqual([]);
});

// fails if: a grant brings the person back to a Room that still asks for another Collection they lack (P1), or does
// not bring them back, with member.reinstated, where they now read the whole requirement
it("granting back reinstates the member only in the Rooms whose whole requirement they read", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, roomId, collectionId } = await scenario(deps);
  const pricing = await newCollection(deps, ada, "Pricing sheet");
  await grant(deps, ada, pricing, bea);
  await grant(deps, ada, pricing, cal);
  const both = await newRoom(deps, bea, "Deals", [cal]);
  await link(deps, bea, both, collectionId);
  await link(deps, bea, both, pricing);
  await revoke(deps, ada, collectionId, cal);
  await revoke(deps, ada, pricing, cal);

  expect(await grantAccess(deps, ada, { collectionId, userId: cal.userId })).toEqual({
    ok: true,
    value: { granted: true, reinstated: 1 },
  });

  expect(codeOf(await listRoomEvents(deps, cal, { roomId, limit: 50 }))).toBe("ok");
  expect(codeOf(await listRoomEvents(deps, cal, { roomId: both, limit: 50 }))).toBe("room_not_found");
  expect(adminLines(await eventsOf(deps, bea, roomId)).map((line) => line.type)).toEqual([
    "member.suspended",
    "member.reinstated",
  ]);
  expect(adminLines(await eventsOf(deps, bea, roomId)).at(-1)).toEqual({
    type: "member.reinstated",
    author: { type: "user", id: ada.userId },
    payload: { userId: cal.userId, name: "Cal", collections: [{ collectionId, name: "Sales playbook" }] },
  });
  expect(adminLines(await eventsOf(deps, bea, both)).map((line) => line.type)).toEqual(["member.suspended"]);

  await grant(deps, ada, pricing, cal);
  expect(codeOf(await listRoomEvents(deps, cal, { roomId: both, limit: 50 }))).toBe("ok");
});

// fails if: the last active admin's suspension is refused or hands the Room to someone else (P8), or their return
// does not give them back the admin role
it("the last active admin suspended leaves the Room without an active admin, and comes back as its admin", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, roomId, collectionId } = await scenario(deps);

  await revoke(deps, ada, collectionId, bea);

  expect(codeOf(await renameRoom(deps, bea, { roomId, eventId: randomUUID(), name: "Renamed" }))).toBe(
    "room_not_found",
  );
  expect(codeOf(await renameRoom(deps, cal, { roomId, eventId: randomUUID(), name: "Renamed" }))).toBe(
    "not_room_admin",
  );
  const room = await getRoom(deps, cal, roomId);
  if (!room.ok) throw new Error(room.error.code);
  // #310: the suspended admin stays among the members, marked, still an admin by role; nobody else became one.
  const members = room.value.members.map((member) => [member.userId, member.role, member.status]);
  expect(members.sort((a, b) => String(a[1]).localeCompare(String(b[1])))).toEqual([
    [bea.userId, "admin", "suspended"],
    [cal.userId, "member", "active"],
  ]);

  await grant(deps, ada, collectionId, bea);

  expect(codeOf(await renameRoom(deps, bea, { roomId, eventId: randomUUID(), name: "Renamed" }))).toBe("ok");
});

// fails if: a revoke in one workspace suspends someone in another, which has a Room and a Collection of its own
it("a revoke in one workspace suspends nobody in another", async () => {
  const deps = makeTestDeps();
  const one = await scenario(deps);
  const zed = await ownerOfNewWorkspace(deps, { subject: "google-zed", email: "zed@other.test", name: "Zed" }, "Other");
  const yan = await personIn(
    deps,
    zed.auth.workspaceId,
    { subject: "google-yan", email: "yan@other.test", name: "Yan" },
    "member",
  );
  const theirs = await newCollection(deps, zed.auth, "Sales playbook");
  await grant(deps, zed.auth, theirs, yan.auth);
  const theirRoom = await newRoom(deps, zed.auth, "Launch", [yan.auth]);
  await link(deps, zed.auth, theirRoom, theirs);

  await revoke(deps, one.ada, one.collectionId, one.cal);

  expect(codeOf(await listRoomEvents(deps, yan.auth, { roomId: theirRoom, limit: 50 }))).toBe("ok");
  expect(adminLines(await eventsOf(deps, zed.auth, theirRoom))).toEqual([]);
});

// fails if: the follow of a person suspended while it is open delivers their own member.suspended, or anything
// written after it, or ends with any reason other than `suspended`
it("the open stream of a suspended member ends with suspended, without member.suspended nor what comes after", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, roomId, collectionId } = await scenario(deps);
  const follow = await followRoom(deps, cal, { roomId });
  if (!follow.ok) throw new Error(follow.error.code);
  const delivered: string[] = [];
  const ended = Promise.withResolvers<string>();
  follow.value.start({
    async deliver(_roomId, events) {
      for (const event of events) {
        delivered.push(event.type === "message.posted" ? event.payload.text : event.type);
      }
    },
    async end(_roomId, reason) {
      ended.resolve(reason);
    },
    fail: (_roomId, error) => ended.reject(error),
  });
  const said = await postMessage(deps, bea, { roomId, eventId: randomUUID(), text: "before" });
  if (!said.ok) throw new Error(said.error.code);
  await expect.poll(() => delivered).toEqual(["before"]);

  await revoke(deps, ada, collectionId, cal);
  const canary = await postMessage(deps, bea, { roomId, eventId: randomUUID(), text: "canary-7f3a" });
  if (!canary.ok) throw new Error(canary.error.code);

  expect(await ended.promise).toBe("suspended");
  await follow.value.stop();
  expect(delivered).toEqual(["before"]);
});

// fails if: the follow ends by the person's status when it reads a page, so a suspension and a return both committed
// while a delivery was paused reach the person, with the canary in between, and the stream never ends
it("a stream paused across a suspension and a return ends at member.suspended, without what came after", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, roomId, collectionId } = await scenario(deps);
  const follow = await followRoom(deps, cal, { roomId });
  if (!follow.ok) throw new Error(follow.error.code);
  const delivered: string[] = [];
  const paused = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let ended: string | null = null;
  follow.value.start({
    async deliver(_roomId, events) {
      for (const event of events) {
        delivered.push(event.type === "message.posted" ? event.payload.text : event.type);
      }
      if (delivered.includes("before") && delivered.length === 1) {
        paused.resolve();
        await resume.promise;
      }
    },
    async end(_roomId, reason) {
      ended = reason;
    },
    fail: (_roomId, error) => {
      throw error;
    },
  });
  const said = await postMessage(deps, bea, { roomId, eventId: randomUUID(), text: "before" });
  if (!said.ok) throw new Error(said.error.code);
  await paused.promise;

  await revoke(deps, ada, collectionId, cal);
  const canary = await postMessage(deps, bea, { roomId, eventId: randomUUID(), text: "canary-while-suspended" });
  if (!canary.ok) throw new Error(canary.error.code);
  await grant(deps, ada, collectionId, cal);
  resume.resolve();

  // Either the stream ends, or the page after the pause reaches the person with their return.
  await expect.poll(() => ended !== null || delivered.includes("member.reinstated")).toBe(true);
  await follow.value.stop();
  expect({ ended, delivered }).toEqual({ ended: "suspended", delivered: ["before"] });
});

// fails if: the run asked for by someone suspended while it generated stops instead of posting (#3, E6), or the
// suspended person receives its reply
it("the run of a member suspended while it generates posts its reply, which the member does not receive", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, roomId, collectionId } = await scenario(deps);
  const agent = await createAgent(deps, ada, ATLAS);
  if (!agent.ok) throw new Error(agent.error.code);
  const added = await addRoomAgent(deps, bea, { roomId, eventId: randomUUID(), agentId: agent.value.id });
  if (!added.ok) throw new Error(added.error.code);
  const text = "@Atlas sum it up";
  const asked = await postMessage(deps, cal, {
    roomId,
    eventId: randomUUID(),
    text,
    ...mentionOf(text, agent.value.id),
  });
  if (!asked.ok) throw new Error(asked.error.code);
  const [run] = await queueRuns(deps, cal, { roomId, triggerSeq: asked.value.event.seq, agentIds: [agent.value.id] });
  if (!run) throw new Error("no run was queued");
  expect(codeOf(await changeRunState(deps, cal, { runId: run.runId, status: "working" }))).toBe("ok");

  await revoke(deps, ada, collectionId, cal);

  expect(codeOf(await postRunReply(deps, cal, { runId: run.runId, text: "All on track." }))).toBe("ok");
  const replies = (await eventsOf(deps, bea, roomId)).flatMap((event) =>
    event.type === "message.posted" && event.author.type === "agent" ? [event.payload.text] : [],
  );
  expect(replies).toEqual(["All on track."]);
  expect(codeOf(await listRoomEvents(deps, cal, { roomId, limit: 50 }))).toBe("room_not_found");
});

/** Whether some active member of the Room holds no grant to a Collection of its entry requirement. */
async function activeMembersWithoutAccess(roomId: string): Promise<string[]> {
  const { rows } = await testWorker().db.$client.query<{ user_id: string }>(
    `select m.user_id from room_member m
       join room_collection rc on rc.room_id = m.room_id and rc.status = 'active'
       join workspace_member wm on wm.workspace_id = m.workspace_id and wm.user_id = m.user_id and wm.role = 'member'
     where m.room_id = $1 and m.status = 'active'
       and not exists (select 1 from collection_grant g where g.collection_id = rc.collection_id
                         and g.user_id = m.user_id and g.status = 'active')`,
    [roomId],
  );
  return rows.map((row) => row.user_id);
}

/** Runs `race` while a test connection holds `FOR UPDATE` on the person's grant to the Collection. */
async function holdingGrant<T>(collectionId: string, userId: string, race: () => Promise<T>): Promise<T> {
  const holder = await testWorker().db.$client.connect();
  try {
    await holder.query("begin");
    await holder.query(
      "select id from collection_grant where collection_id = $1 and user_id = $2 and status = 'active' for update",
      [collectionId, userId],
    );
    const raced = await race();
    await holder.query("rollback");
    return raced;
  } finally {
    holder.release();
  }
}

// fails if: a revoke that read the Rooms requiring the Collection before an agent brought it into another Room does
// not start again, and leaves that Room with an active member who holds no grant
it("a revoke racing an agent bringing the Collection into another Room: the member ends suspended there", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, roomId, collectionId } = await scenario(deps);
  const second = await newRoom(deps, bea, "Pricing", [cal]);

  // The agent's entry holds the Collection and waits on Cal's grant; the revoke, which read the Rooms before the entry
  // committed, waits on the Collection.
  const { linked, revoked } = await holdingGrant(collectionId, cal.userId, async () => {
    const linking = await startAndWait(1, async () => (await agentBringingIn(deps, bea, second, [collectionId])).added);
    const revoking = await startAndWait(2, () => revokeAccess(deps, ada, { collectionId, userId: cal.userId }));
    return { linked: linking.pending, revoked: revoking.pending };
  });

  expect(codeOf(await linked)).toBe("ok");
  expect(await revoked).toEqual({ ok: true, value: { revoked: true, suspended: 2 } });
  expect(await activeMembersWithoutAccess(second)).toEqual([]);
  expect(await activeMembersWithoutAccess(roomId)).toEqual([]);
  expect((await eventsOf(deps, bea, second)).map((event) => event.type).slice(-2)).toEqual([
    "collection.added",
    "member.suspended",
  ]);
});

// fails if: a revoke does not see a person who entered a Room requiring the Collection while it waited for the
// Collection, and leaves them active there without a grant
it("a revoke racing the member's entry into another Room that requires the Collection: they end suspended there", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, roomId, collectionId } = await scenario(deps);
  const second = await newRoom(deps, bea, "Pricing", []);
  await link(deps, bea, second, collectionId);

  // The revoke read the Rooms requiring the Collection, and waits for it; Cal enters another one meanwhile.
  const { pending } = await holdingRow("select id from collection where id = $1 for share", collectionId, async () => {
    const revoking = await startAndWait(1, () => revokeAccess(deps, ada, { collectionId, userId: cal.userId }));
    const added = await addRoomMember(
      deps,
      bea,
      { roomId: second, eventId: randomUUID(), userId: cal.userId },
      entryAccess,
    );
    expect(codeOf(added)).toBe("ok");
    return revoking;
  });

  expect(await pending).toEqual({ ok: true, value: { revoked: true, suspended: 2 } });
  expect(await activeMembersWithoutAccess(second)).toEqual([]);
  expect(codeOf(await listRoomEvents(deps, cal, { roomId: second, limit: 50 }))).toBe("room_not_found");
  expect(codeOf(await listRoomEvents(deps, cal, { roomId, limit: 50 }))).toBe("room_not_found");
});

// fails if: a revoke reads the Rooms requiring the Collection while an entry of the person into one of them, already
// holding their grants, is in progress, and suspends them only in the Rooms of before the entry committed
it("a revoke waiting for an entry that holds the member's grants: they end suspended in the Room entered", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, roomId, collectionId } = await scenario(deps);
  const second = await newRoom(deps, bea, "Pricing", []);
  await link(deps, bea, second, collectionId);

  // The entry holds Cal's grants and waits at the foreign key of the membership it writes; the revoke comes after.
  const { added, revoked } = await holdingPerson(cal, async () => {
    const adding = await startAndWait(1, () =>
      addRoomMember(deps, bea, { roomId: second, eventId: randomUUID(), userId: cal.userId }, entryAccess),
    );
    const revoking = await startAndWait(2, () => revokeAccess(deps, ada, { collectionId, userId: cal.userId }));
    return { added: adding.pending, revoked: revoking.pending };
  });

  expect(codeOf(await added)).toBe("ok");
  expect(await revoked).toEqual({ ok: true, value: { revoked: true, suspended: 2 } });
  expect(await activeMembersWithoutAccess(second)).toEqual([]);
  expect(codeOf(await listRoomEvents(deps, cal, { roomId: second, limit: 50 }))).toBe("room_not_found");
  expect(codeOf(await listRoomEvents(deps, cal, { roomId, limit: 50 }))).toBe("room_not_found");
});

// fails if: two revokes of the same person at once deadlock, leave them active somewhere they lack access, or write
// two member.suspended in the Room that requires both Collections
it("two revokes of the same person at once suspend them once in each Room", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, roomId, collectionId } = await scenario(deps);
  const pricing = await newCollection(deps, ada, "Pricing sheet");
  await grant(deps, ada, pricing, bea);
  await grant(deps, ada, pricing, cal);
  const second = await newRoom(deps, bea, "Pricing", [cal]);
  await link(deps, bea, second, pricing);
  const both = await newRoom(deps, bea, "Deals", [cal]);
  await link(deps, bea, both, collectionId);
  await link(deps, bea, both, pricing);

  const results = await holdingRoom(both, async () => {
    const first = await startAndWait(1, () => revokeAccess(deps, ada, { collectionId, userId: cal.userId }));
    const other = await startAndWait(2, () => revokeAccess(deps, ada, { collectionId: pricing, userId: cal.userId }));
    return [first.pending, other.pending];
  });

  expect((await Promise.all(results)).map(codeOf)).toEqual(["ok", "ok"]);
  const suspensions = async (id: string) =>
    (await eventsOf(deps, bea, id)).filter((event) => event.type === "member.suspended").length;
  expect([await suspensions(roomId), await suspensions(second), await suspensions(both)]).toEqual([1, 1, 1]);
  for (const id of [roomId, second, both]) {
    expect(codeOf(await listRoomEvents(deps, cal, { roomId: id, limit: 50 }))).toBe("room_not_found");
  }
});

// fails if: a revoke changes the person's grant before holding all of their grants, so two revokes in Collections
// required by different Rooms each hold the grant it changed and wait for the other's (40P01, deadlock detected)
it("two revokes of the same person in Collections of different Rooms, with a grant change between, both finish", async () => {
  let now = new Date("2026-01-01T00:00:00.000Z");
  const deps = makeTestDeps({ clock: { now: () => now } });
  const { ada, bea, cal, roomId, collectionId } = await scenario(deps);
  const pricing = await newCollection(deps, ada, "Pricing sheet");
  const notes = await newCollection(deps, ada, "Call notes");
  // Ids follow the clock: Cal's grant to Call notes, a second later than the first, comes before the one to Pricing
  // sheet, so the first revoke meets it, held, before the grant the second revoke changes.
  for (const [collection, person] of [
    [notes, cal],
    [pricing, bea],
    [pricing, cal],
  ] as const) {
    now = new Date(now.getTime() + 1_000);
    await grant(deps, ada, collection, person);
  }
  const second = await newRoom(deps, bea, "Pricing", [cal]);
  await link(deps, bea, second, pricing);

  // A change to Cal's third grant, in progress, holds its row: each revoke meets it after changing its own grant.
  const results = await holdingRow(
    "select id from collection_grant where collection_id = $1 and status = 'active' for update",
    notes,
    async () => {
      const first = await startAndWait(1, () => revokeAccess(deps, ada, { collectionId, userId: cal.userId }));
      const other = await startAndWait(2, () => revokeAccess(deps, ada, { collectionId: pricing, userId: cal.userId }));
      return [first.pending, other.pending];
    },
  );

  const settled = await Promise.allSettled(results);
  expect(settled.map((one) => (one.status === "fulfilled" ? codeOf(one.value) : pgCode(one.reason)))).toEqual([
    "ok",
    "ok",
  ]);
  for (const id of [roomId, second]) {
    expect(codeOf(await listRoomEvents(deps, cal, { roomId: id, limit: 50 }))).toBe("room_not_found");
  }
});

// fails if: the read of a person's grants under a Room's lock holds them in the table's order instead of by id, so a
// grant to an unlinked Collection, which locks the same grants by id, holds one the read still needs and waits for
// one it already holds (40P01, deadlock detected)
it("a read of the entry requirement under the Room's lock and a grant to another Collection both finish", async () => {
  let now = new Date("2026-01-01T00:00:00.000Z");
  const deps = makeTestDeps({ clock: { now: () => now } });
  const { ada, cal, roomId } = await scenario(deps);
  const notes = await newCollection(deps, ada, "Call notes");
  const pricing = await newCollection(deps, ada, "Pricing sheet");
  const deck = await newCollection(deps, ada, "Board deck");
  // Ids follow the clock: each grant made a second earlier gets a smaller id, while the table keeps them in the order
  // they were written. Cal's grants lie in the reverse of their ids' order, Call notes in the middle.
  for (const collection of [notes, pricing]) {
    now = new Date(now.getTime() - 1_000);
    await grant(deps, ada, collection, cal);
  }

  // A change to Cal's middle grant, in progress, holds its row; the read and the grant each meet it holding another.
  const results = await holdingRow(
    "select id from collection_grant where collection_id = $1 and status = 'active' for update",
    notes,
    async () => {
      const read = await startAndWait(1, () =>
        deps.db.transaction(async (tx) => {
          await lockRoom(tx, cal, roomId);
          return findEntryRequirement({ db: tx, logger: deps.logger }, cal, { roomId, userId: cal.userId });
        }),
      );
      const granting = await startAndWait(2, () => grantAccess(deps, ada, { collectionId: deck, userId: cal.userId }));
      return [read.pending, granting.pending];
    },
  );

  const settled = await Promise.allSettled(results);
  expect(settled.map((one) => (one.status === "fulfilled" ? codeOf(one.value) : pgCode(one.reason)))).toEqual([
    "ok",
    "ok",
  ]);
});

/** Runs `race` while a test connection holds the row `lockSql` locks, and lets it go when `race` returns. */
async function holdingRow<T>(lockSql: string, id: string, race: () => Promise<T>): Promise<T> {
  const holder = await testWorker().db.$client.connect();
  try {
    await holder.query("begin");
    await holder.query(lockSql, [id]);
    const raced = await race();
    await holder.query("commit");
    return raced;
  } finally {
    holder.release();
  }
}

// fails if: a person who joined the workspace and entered its General suspended, for lacking a Collection of it (#3,
// P7), does not come back on their own when they receive the grant
it("a person who entered the General suspended comes back to it on receiving the grant", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const [general] = await listRooms(deps, owner.auth);
  if (!general) throw new Error("the workspace has no General");
  const collectionId = await newCollection(deps, owner.auth, "Sales playbook");
  await link(deps, owner.auth, general.id, collectionId);
  const dan = await personIn(deps, owner.auth.workspaceId, cal, "member");
  // As the acceptance of the invite leaves them (#303): in the General, suspended.
  await testWorker().db.$client.query(
    `insert into room_member (id, workspace_id, room_id, user_id, role, status, created_at, suspended_at)
     values (gen_random_uuid(), $1, $2, $3, 'member', 'suspended', now(), now())`,
    [owner.auth.workspaceId, general.id, dan.auth.userId],
  );
  expect(await listRooms(deps, dan.auth)).toEqual([
    expect.objectContaining({ id: general.id, mentioned: false, suspended: true }),
  ]);

  expect(await grantAccess(deps, owner.auth, { collectionId, userId: dan.auth.userId })).toEqual({
    ok: true,
    value: { granted: true, reinstated: 1 },
  });

  expect(codeOf(await listRoomEvents(deps, dan.auth, { roomId: general.id, limit: 50 }))).toBe("ok");
  expect(await listRooms(deps, dan.auth)).toEqual([expect.objectContaining({ id: general.id, suspended: false })]);
});

// fails if: a suspended member cannot be taken out of the Room, a suspended admin counts as its last active admin,
// or a grant brings back someone removed while suspended
it("an admin removes a suspended admin, who does not come back with the grant", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, roomId, collectionId } = await scenario(deps);
  const promoted = await changeMemberRole(deps, bea, {
    roomId,
    eventId: randomUUID(),
    userId: cal.userId,
    role: "admin",
  });
  expect(codeOf(promoted)).toBe("ok");
  await revoke(deps, ada, collectionId, cal);

  expect(codeOf(await removeRoomMember(deps, bea, { roomId, eventId: randomUUID(), userId: cal.userId }))).toBe("ok");
  expect(await grantAccess(deps, ada, { collectionId, userId: cal.userId })).toEqual({
    ok: true,
    value: { granted: true, reinstated: 0 },
  });
  expect(codeOf(await listRoomEvents(deps, cal, { roomId, limit: 50 }))).toBe("room_not_found");
  expect(await listRooms(deps, cal)).toEqual([]);
});
