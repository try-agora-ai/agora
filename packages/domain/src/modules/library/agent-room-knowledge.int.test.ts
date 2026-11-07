import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Clock } from "../../platform/clock.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { holdingCollection, holdingWorkspace, lockWaiters, startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { ATLAS, memberOfRoom } from "../../testing/runs.ts";
import { testWorker } from "../../testing/worker.ts";
import { archiveAgent, createAgent, restoreAgent } from "../agents/index.ts";
import {
  addRoomAgent,
  addRoomMember,
  archiveRoom,
  changeMemberRole,
  createRoom,
  findPermissionsVersion,
  listRoomAgentIds,
  listRoomEvents,
  listRooms,
  postMessage,
  removeRoomAgent,
} from "../rooms/index.ts";
import { changeRunState, postRunReply, queueRuns } from "../runs/index.ts";
import { createCollection } from "./create-collection.ts";
import { entryAccess, findRequiredCollectionIds } from "./entry-requirement.ts";
import { grantAccess } from "./grant-access.ts";
import { linkCollection } from "./link-collection.ts";
import { listCollections } from "./list-collections.ts";
import { previewRoomAgentEntry } from "./preview-room-agent-entry.ts";
import { removeCollection } from "./remove-collection.ts";
import { revokeAccess } from "./revoke-access.ts";
import { listRoomCollectionRecords } from "./room-collections.repo.ts";
import { unlinkCollection } from "./unlink-collection.ts";

// #754 (ADR-0082): an agent brings the Collections it knows into a Room as it enters, and takes them out as it leaves.

type TestDeps = ReturnType<typeof makeTestDeps>;

/**
 * Deps whose clock moves a second at each reading, so a Collection made later has a later id: the agent's Collections
 * are locked, and their events written, in the order of their ids (ADR-0026).
 */
function newDeps(): TestDeps {
  let now = new Date("2026-11-01T10:00:00.000Z").getTime();
  const clock: Clock = {
    now: () => {
      now += 1_000;
      return new Date(now);
    },
  };
  return makeTestDeps({ clock });
}

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };
const cal = { subject: "google-cal", email: "cal@acme.test", name: "Cal" };
const dan = { subject: "google-dan", email: "dan@acme.test", name: "Dan" };

async function collectionOf(deps: TestDeps, owner: AuthContext, name: string) {
  const created = await createCollection(deps, owner, { name, items: [] });
  if (!created.ok) throw new Error(created.error.code);
  return created.value.id;
}

async function agentOf(deps: TestDeps, owner: AuthContext, name: string, collectionIds: string[]) {
  const created = await createAgent(deps, owner, { ...ATLAS, name, instructions: `You are ${name}.`, collectionIds });
  if (!created.ok) throw new Error(created.error.code);
  return created.value.id;
}

/** Ada's workspace, its default Room, and Sales playbook and Pricing, which nobody else reads yet. */
async function acme(deps: TestDeps) {
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  const [room] = await listRooms(deps, owner);
  if (!room) throw new Error("the workspace has no default Room");
  const sales = await collectionOf(deps, owner, "Sales playbook");
  const pricing = await collectionOf(deps, owner, "Pricing");
  return { owner, roomId: room.id, sales, pricing };
}

const add = (deps: TestDeps, admin: AuthContext, roomId: string, agentId: string, eventId = randomUUID()) =>
  addRoomAgent(deps, admin, { roomId, eventId, agentId });
const remove = (deps: TestDeps, admin: AuthContext, roomId: string, agentId: string) =>
  removeRoomAgent(deps, admin, { roomId, eventId: randomUUID(), agentId });

/** The Room's events after `after`, as type, the Collection's name and whether it carries a version and an agent. */
async function eventsAfter(deps: TestDeps, viewer: AuthContext, roomId: string, after: number) {
  const page = await listRoomEvents(deps, viewer, { roomId, after, limit: 50 });
  if (!page.ok) throw new Error(page.error.code);
  return page.value.events.map((event) =>
    event.type === "collection.added" || event.type === "collection.removed"
      ? [event.type, event.payload.name, event.payload.agentId, event.payload.permissionsVersion]
      : [event.type],
  );
}

async function lastSeq(deps: TestDeps, viewer: AuthContext, roomId: string) {
  const page = await listRoomEvents(deps, viewer, { roomId, limit: 1 });
  if (!page.ok) throw new Error(page.error.code);
  return page.value.events.at(-1)?.seq ?? 0;
}

async function versionOf(deps: TestDeps, viewer: AuthContext, roomId: string) {
  const version = await findPermissionsVersion(deps.db, viewer, roomId);
  if (version === undefined) throw new Error("the Room has no version of its permissions");
  return version;
}

const roomCollections = async (deps: TestDeps, owner: AuthContext, roomId: string) =>
  (await listRoomCollectionRecords(deps.db, owner, roomId)).map((record) => record.collectionId);

// fails if: an agent enters a Room whose active member does not read a Collection it brings, the refusal does not say
// who lacks what, or the refused entry writes the agent, a Collection, an event or a version
it("an agent whose Collection an active member does not read is refused, naming who and what, and nothing is written", async () => {
  const deps = newDeps();
  const { owner, roomId, sales, pricing } = await acme(deps);
  const member = await memberOfRoom(deps, owner, roomId, cal);
  await grantAccess(deps, owner, { collectionId: sales, userId: member.userId });
  const atlas = await agentOf(deps, owner, "Atlas", [sales, pricing]);
  const seq = await lastSeq(deps, owner, roomId);
  const version = await versionOf(deps, owner, roomId);

  const refused = await add(deps, owner, roomId, atlas);

  expect(refused).toEqual({
    ok: false,
    error: {
      code: "members_without_access",
      userIds: [member.userId],
      collections: [{ collectionId: pricing, name: "Pricing" }],
      hiddenCollectionCount: 0,
    },
  });
  expect(await listRoomAgentIds(deps.db, owner, roomId)).toEqual([]);
  expect(await roomCollections(deps, owner, roomId)).toEqual([]);
  expect(await eventsAfter(deps, owner, roomId, seq)).toEqual([]);
  expect(await versionOf(deps, owner, roomId)).toBe(version); // ADR-0014: who and what by count only, never by name.
  const refusal = deps.logger.lines.find((line) => line.msg === "room agent change refused");
  expect(refusal).toMatchObject({ reason: "members_without_access", missingCount: 1, collectionCount: 1 });
  expect(JSON.stringify(deps.logger.lines)).not.toContain("Pricing");
});

// fails if: the version of the permissions does not rise once for each Collection new to the Room, an agent that
// brings a Collection another agent brought gets no row of its own, or the events do not say which agent brought what
it("an agent brings its Collections, one version each new one; a second agent with one of them only adds its row", async () => {
  const deps = newDeps();
  const { owner, roomId, sales, pricing } = await acme(deps);
  const atlas = await agentOf(deps, owner, "Atlas", [sales, pricing]);
  const scout = await agentOf(deps, owner, "Scout", [sales]);
  const version = await versionOf(deps, owner, roomId);
  const seq = await lastSeq(deps, owner, roomId);

  const first = await add(deps, owner, roomId, atlas);
  const second = await add(deps, owner, roomId, scout);

  expect([first.ok, second.ok]).toEqual([true, true]);
  // Collections in the order of their ids: Sales playbook was made first.
  expect(await eventsAfter(deps, owner, roomId, seq)).toEqual([
    ["agent.added"],
    ["collection.added", "Sales playbook", atlas, version + 1],
    ["collection.added", "Pricing", atlas, version + 2],
    ["agent.added"],
    ["collection.added", "Sales playbook", scout, undefined],
  ]);
  expect(await versionOf(deps, owner, roomId)).toBe(version + 2);
  expect(await roomCollections(deps, owner, roomId)).toEqual([pricing, sales]);
});

// fails if: an agent leaving takes out another agent's Collection, keeps its own rows, or narrows the permissions for
// a Collection the Room still has
it("an agent leaving takes out only its rows: a Collection another agent brought stays, and only the leaving one narrows", async () => {
  const deps = newDeps();
  const { owner, roomId, sales, pricing } = await acme(deps);
  const atlas = await agentOf(deps, owner, "Atlas", [sales, pricing]);
  const scout = await agentOf(deps, owner, "Scout", [sales]);
  for (const agentId of [atlas, scout]) expect((await add(deps, owner, roomId, agentId)).ok).toBe(true);
  const version = await versionOf(deps, owner, roomId);
  const seq = await lastSeq(deps, owner, roomId);

  const removed = await remove(deps, owner, roomId, atlas);

  expect(removed.ok).toBe(true);
  expect(await eventsAfter(deps, owner, roomId, seq)).toEqual([
    ["agent.removed"],
    ["collection.removed", "Sales playbook", atlas, undefined],
    ["collection.removed", "Pricing", atlas, version + 1],
  ]);
  expect(await versionOf(deps, owner, roomId)).toBe(version + 1);
  expect(await roomCollections(deps, owner, roomId)).toEqual([sales]);
});

/** `agentId` answers in the Room: Ada mentions it and its run posts a reply. */
async function answers(deps: TestDeps, owner: AuthContext, roomId: string, agentId: string, name: string) {
  const text = `@${name} go`;
  const mention = { type: "agent" as const, id: agentId };
  const asked = await postMessage(deps, owner, {
    roomId,
    eventId: randomUUID(),
    text,
    mentions: [mention],
    mentionSpans: [{ ...mention, start: 0, end: name.length + 1 }],
  });
  if (!asked.ok) throw new Error(asked.error.code);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: asked.value.event.seq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  await changeRunState(deps, owner, { runId: run.runId, status: "working" });
  const posted = await postRunReply(deps, owner, { runId: run.runId, text: "Done." });
  if (!posted.ok) throw new Error(posted.error.code);
}

// fails if: a Collection an agent brought stays in the entry requirement after it left when only another agent
// answered, or leaves it when the agent that brought it answered (P9, by agent)
it("a Collection an agent took out stays in the entry requirement only if that agent answered while it was there", async () => {
  const deps = newDeps();
  const { owner, roomId, sales, pricing } = await acme(deps);
  const atlas = await agentOf(deps, owner, "Atlas", [sales]);
  const scout = await agentOf(deps, owner, "Scout", [pricing]);
  const quiet = await agentOf(deps, owner, "Quiet", []);
  for (const agentId of [atlas, scout, quiet]) expect((await add(deps, owner, roomId, agentId)).ok).toBe(true);

  await answers(deps, owner, roomId, atlas, "Atlas");
  await answers(deps, owner, roomId, quiet, "Quiet");
  for (const agentId of [atlas, scout]) expect((await remove(deps, owner, roomId, agentId)).ok).toBe(true);

  expect(await findRequiredCollectionIds(deps.db, owner, roomId)).toEqual([sales]);
  const person = await memberOfRoomOrRefused(deps, owner, roomId);
  expect(person).toEqual({
    ok: false,
    error: { code: "missing_access", collections: [{ collectionId: sales, name: "Sales playbook" }] },
  });
});

/** Dan, a member without any grant, put in the Room by Ada: the entry the requirement decides. */
async function memberOfRoomOrRefused(deps: TestDeps, owner: AuthContext, roomId: string) {
  const person = await personIn(deps, owner.workspaceId, dan, "member");
  return addRoomMember(deps, owner, { roomId, eventId: randomUUID(), userId: person.auth.userId }, entryAccess);
}

// fails if: a resent entry writes the agent's Collections or their events twice, or a Collection of another workspace
// reaches this Room through an agent
it("a resent entry writes nothing twice, and another workspace's agent brings nothing here", async () => {
  const deps = newDeps();
  const { owner, roomId, sales } = await acme(deps);
  const { auth: other } = await ownerOfNewWorkspace(deps, bob, "Globex");
  const theirs = await agentOf(deps, other, "Theirs", [await collectionOf(deps, other, "Globex wiki")]);
  const atlas = await agentOf(deps, owner, "Atlas", [sales]);
  const eventId = randomUUID();
  const seq = await lastSeq(deps, owner, roomId);
  const version = await versionOf(deps, owner, roomId);

  const first = await add(deps, owner, roomId, atlas, eventId);
  const again = await add(deps, owner, roomId, atlas, eventId);
  const foreign = await add(deps, owner, roomId, theirs);

  expect([first.ok && first.value.resent, again.ok && again.value.resent]).toEqual([false, true]);
  expect(foreign).toEqual({ ok: false, error: { code: "agent_not_found" } });
  expect(await eventsAfter(deps, owner, roomId, seq)).toEqual([
    ["agent.added"],
    ["collection.added", "Sales playbook", atlas, version + 1],
  ]);
  expect(await roomCollections(deps, owner, roomId)).toEqual([sales]);
});

// fails if: a Collection an agent knows is removed from the Library, which would leave the agent knowing nothing of it
it("a Collection an active agent knows is not removed, and the refusal counts the agents", async () => {
  const deps = newDeps();
  const { owner, sales, pricing } = await acme(deps);
  await agentOf(deps, owner, "Atlas", [sales]);
  await agentOf(deps, owner, "Scout", [sales, pricing]);

  expect(await removeCollection(deps, owner, sales)).toEqual({
    ok: false,
    error: { code: "collection_in_use", roomCount: 0, agentCount: 2 },
  });
});

// fails if: someone other than an admin of the Room adds an agent, an archived Room takes one, or the archive is said
// before the person's own permission
it("only an admin adds the agent, and an archived Room takes none", async () => {
  const deps = newDeps();
  const { owner, sales } = await acme(deps);
  const atlas = await agentOf(deps, owner, "Atlas", [sales]);
  const room = await createRoom(deps, owner, { name: "Launch" });
  if (!room.ok) throw new Error(room.error.code);
  const member = await memberOfRoom(deps, owner, room.value.id, cal);

  const byMember = await add(deps, member, room.value.id, atlas);
  const archived = await archiveRoom(deps, owner, { roomId: room.value.id, eventId: randomUUID() });
  const intoArchived = await add(deps, owner, room.value.id, atlas);
  const memberIntoArchived = await add(deps, member, room.value.id, atlas);

  expect(archived.ok).toBe(true);
  expect([byMember, intoArchived, memberIntoArchived].map((result) => (result.ok ? "ok" : result.error.code))).toEqual([
    "not_room_admin",
    "room_archived",
    "not_room_admin",
  ]);
});

// fails if: an agent brings into the Room a Collection removed since it was saved, or taking out an agent that is not
// in the Room is not refused
it("a Collection removed while the agent was archived is not brought, and an agent not in the Room is not taken out", async () => {
  const deps = newDeps();
  const { owner, roomId, sales, pricing } = await acme(deps);
  const atlas = await agentOf(deps, owner, "Atlas", [sales, pricing]);
  expect((await archiveAgent(deps, owner, atlas)).ok).toBe(true);
  expect((await removeCollection(deps, owner, pricing)).ok).toBe(true);
  expect((await restoreAgent(deps, owner, atlas, {})).ok).toBe(true);

  const outside = await remove(deps, owner, roomId, atlas);
  const entered = await add(deps, owner, roomId, atlas);

  expect(outside).toEqual({ ok: false, error: { code: "agent_not_in_room" } });
  expect(entered.ok).toBe(true);
  expect(await roomCollections(deps, owner, roomId)).toEqual([sales]);
});

// fails if: an event read back carries a version or an agent it did not record
it("the Collection events read back carry only the version and the agent they recorded", async () => {
  const deps = newDeps();
  const { owner, roomId, sales, pricing } = await acme(deps);
  const scout = await agentOf(deps, owner, "Scout", [sales]);
  const linked = await linkCollection(deps, owner, { roomId, eventId: randomUUID(), collectionId: sales });
  expect(linked.ok).toBe(true);
  const seq = await lastSeq(deps, owner, roomId);
  const atlas = await agentOf(deps, owner, "Atlas", [pricing]);
  expect((await add(deps, owner, roomId, scout)).ok).toBe(true);
  expect((await add(deps, owner, roomId, atlas)).ok).toBe(true);
  const version = await versionOf(deps, owner, roomId);

  const page = await listRoomEvents(deps, owner, { roomId, after: seq - 1, limit: 50 });
  if (!page.ok) throw new Error(page.error.code);
  const payloads = page.value.events.filter((event) => event.type === "collection.added").map((event) => event.payload);

  expect(payloads).toStrictEqual([
    { collectionId: sales, name: "Sales playbook", permissionsVersion: version - 1 },
    { collectionId: sales, name: "Sales playbook", agentId: scout },
    { collectionId: pricing, name: "Pricing", agentId: atlas, permissionsVersion: version },
  ]);
});

// fails if: the Room's Collections list names the last one who brought a Collection, instead of the first
it("a Collection an agent and an admin both brought is listed once, as the first one brought it", async () => {
  const deps = newDeps();
  const { owner, roomId, sales } = await acme(deps);
  const atlas = await agentOf(deps, owner, "Atlas", [sales]);
  expect((await add(deps, owner, roomId, atlas)).ok).toBe(true);
  const [first] = await listRoomCollectionRecords(deps.db, owner, roomId);
  expect((await linkCollection(deps, owner, { roomId, eventId: randomUUID(), collectionId: sales })).ok).toBe(true);

  const records = await listRoomCollectionRecords(deps.db, owner, roomId);

  expect(records).toEqual([first]);
});

// fails if: an agent's entry reads the roles of the Room's members before it holds the workspace's row, so a change of
// role in progress is not waited for (ADR-0026)
it("an agent's entry waits for a change in progress on the workspace's row", async () => {
  const deps = newDeps();
  const { owner, roomId, sales } = await acme(deps);
  const atlas = await agentOf(deps, owner, "Atlas", [sales]);

  const entering = await holdingWorkspace(owner.workspaceId, async () => {
    const started = await startAndWait(1, () => add(deps, owner, roomId, atlas));
    expect(await lockWaiters()).toBe(1);
    // Wrapped: the helper lets the row go once this returns, and the entry finishes after.
    return started;
  });

  expect((await entering.pending).ok).toBe(true);
});

// fails if: an entry whose admin lost the Room between the first check and the Room's lock goes on as if they had it
it("an admin who leaves the Room while the entry waits for its lock gets the Room as not found", async () => {
  const deps = newDeps();
  const { owner, sales } = await acme(deps);
  const atlas = await agentOf(deps, owner, "Atlas", [sales]);
  // A member, not an Owner, who sees the Room only through being in it.
  const admin = (await personIn(deps, owner.workspaceId, dan, "member")).auth;
  const room = await createRoom(deps, admin, { name: "Launch" });
  if (!room.ok) throw new Error(room.error.code);
  const roomId = room.value.id;
  // A change of the Room's members in progress: it holds the Room's row and takes the admin out.
  const changing = await testWorker().db.$client.connect();
  let entering: { pending: ReturnType<typeof add> };
  try {
    await changing.query("begin");
    await changing.query("select id from room where id = $1 for update", [roomId]);
    await changing.query(
      "update room_member set status = 'removed', removed_at = now() where room_id = $1 and user_id = $2",
      [roomId, admin.userId],
    );
    entering = await startAndWait(1, () => add(deps, admin, roomId, atlas));
    await changing.query("commit");
  } finally {
    changing.release();
  }

  expect(await entering.pending).toEqual({ ok: false, error: { code: "room_not_found" } });
});

// fails if: an admin who does not read all an agent knows, and so does not see it (#945), learns from adding it that it
// exists, or the names of its Collections (ADR-0082, B1 of the review of #754), or the entry writes anything
it("an admin who does not see the agent gets it as not found, and nothing is written", async () => {
  const deps = newDeps();
  const { owner, sales, pricing } = await acme(deps);
  const admin = (await personIn(deps, owner.workspaceId, dan, "member")).auth;
  const member = (await personIn(deps, owner.workspaceId, cal, "member")).auth;
  await grantAccess(deps, owner, { collectionId: sales, userId: admin.userId });
  await grantAccess(deps, owner, { collectionId: pricing, userId: member.userId });
  const room = await createRoom(deps, admin, { name: "Launch" });
  if (!room.ok) throw new Error(room.error.code);
  const joined = await addRoomMember(
    deps,
    admin,
    { roomId: room.value.id, eventId: randomUUID(), userId: member.userId },
    entryAccess,
  );
  expect(joined.ok).toBe(true);
  const atlas = await agentOf(deps, owner, "Atlas", [sales, pricing]);
  const seq = await lastSeq(deps, admin, room.value.id);

  const refused = await add(deps, admin, room.value.id, atlas);

  expect(refused).toEqual({ ok: false, error: { code: "agent_not_found" } });
  expect(await listRoomAgentIds(deps.db, owner, room.value.id)).toEqual([]);
  expect(await eventsAfter(deps, admin, room.value.id, seq)).toEqual([]);
});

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

// fails if: an entry holds a member's grants in the order of their Collections, not of the grants, and a revoke of
// another grant of the same person, locking them by id, deadlocks with it (B2 of the review of #754, ADR-0054)
it("an entry and a revoke of another grant of the same member take the grants in one order, and both go through", async () => {
  const deps = newDeps();
  const { owner, roomId, sales } = await acme(deps);
  const docs = await collectionOf(deps, owner, "Docs");
  const wiki = await collectionOf(deps, owner, "Wiki");
  const member = await memberOfRoom(deps, owner, roomId, cal);
  // Granted Docs before Sales: the grant to Docs has the smaller id, Sales the smaller Collection id.
  for (const collectionId of [docs, sales, wiki]) {
    expect((await grantAccess(deps, owner, { collectionId, userId: member.userId })).ok).toBe(true);
  }
  const atlas = await agentOf(deps, owner, "Atlas", [sales, docs]);

  const { entering, revoking } = await holdingGrant(sales, member.userId, async () => {
    const entering = await startAndWait(1, () => add(deps, owner, roomId, atlas));
    const revoking = await startAndWait(2, () =>
      revokeAccess(deps, owner, { collectionId: wiki, userId: member.userId }),
    );
    return { entering, revoking };
  });

  expect((await entering.pending).ok).toBe(true);
  expect((await revoking.pending).ok).toBe(true);
});

// fails if: an entry decides on a grant in progress without waiting for it, refusing an agent the member is being
// granted access to
it("an entry waits for a grant in progress to the Collection the agent brings, and then lets the agent in", async () => {
  const deps = newDeps();
  const { owner, roomId, pricing } = await acme(deps);
  const member = await memberOfRoom(deps, owner, roomId, cal);
  const atlas = await agentOf(deps, owner, "Atlas", [pricing]);

  const { granting, entering } = await holdingCollection(pricing, async () => {
    const granting = await startAndWait(1, () =>
      grantAccess(deps, owner, { collectionId: pricing, userId: member.userId }),
    );
    const entering = await startAndWait(2, () => add(deps, owner, roomId, atlas));
    return { granting, entering };
  });

  expect((await granting.pending).ok).toBe(true);
  expect((await entering.pending).ok).toBe(true);
});

// fails if: an admin's unlink says a Collection left the Room while an agent keeps it there, or Library counts one
// Room twice for two agents that brought the same Collection to it
it("an admin's unlink of a Collection an agent keeps is refused, and Library counts its Room once", async () => {
  const deps = newDeps();
  const { owner, roomId, sales } = await acme(deps);
  for (const name of ["Atlas", "Scout"]) {
    expect((await add(deps, owner, roomId, await agentOf(deps, owner, name, [sales]))).ok).toBe(true);
  }
  expect((await linkCollection(deps, owner, { roomId, eventId: randomUUID(), collectionId: sales })).ok).toBe(true);
  const seq = await lastSeq(deps, owner, roomId);

  const unlinked = await unlinkCollection(deps, owner, { roomId, eventId: randomUUID(), collectionId: sales });

  expect(unlinked).toEqual({ ok: false, error: { code: "collection_kept_by_agent" } });
  expect(await eventsAfter(deps, owner, roomId, seq)).toEqual([]);
  const { collections } = await listCollections(deps, owner);
  expect(collections.find((collection) => collection.id === sales)?.roomCount).toBe(1);
});

// fails if: an admin who reads all a second agent knows gets it as not found because one of its Collections is in the
// Room already, or the preview and the entry disagree (#945, B1 of its review)
it("an admin who reads a Collection the Room has adds a second agent that knows it", async () => {
  const deps = newDeps();
  const { owner, sales } = await acme(deps);
  const admin = (await personIn(deps, owner.workspaceId, dan, "member")).auth;
  await grantAccess(deps, owner, { collectionId: sales, userId: admin.userId });
  const room = await createRoom(deps, admin, { name: "Deals" });
  if (!room.ok) throw new Error(room.error.code);
  const first = await agentOf(deps, owner, "Atlas", [sales]);
  const second = await agentOf(deps, owner, "Scout", [sales]);
  expect((await add(deps, admin, room.value.id, first)).ok).toBe(true);

  const preview = await previewRoomAgentEntry(deps, admin, { roomId: room.value.id, agentId: second });
  const entered = await add(deps, admin, room.value.id, second);

  expect(preview).toEqual({ ok: true, value: { missingAccess: [] } });
  expect(entered.ok).toBe(true);
});

// fails if: the agent's visibility is decided on another member's access than the admin adding it (#945)
it("an admin who reads the agent adds it to a Room whose first member does not: the refusal names that member", async () => {
  const deps = newDeps();
  const { owner, sales } = await acme(deps);
  const first = (await personIn(deps, owner.workspaceId, cal, "member")).auth;
  const admin = (await personIn(deps, owner.workspaceId, dan, "member")).auth;
  await grantAccess(deps, owner, { collectionId: sales, userId: admin.userId });
  const room = await createRoom(deps, first, { name: "Deals" });
  if (!room.ok) throw new Error(room.error.code);
  const roomId = room.value.id;
  const joined = await addRoomMember(deps, first, { roomId, eventId: randomUUID(), userId: admin.userId }, entryAccess);
  expect(joined.ok).toBe(true);
  const promoted = await changeMemberRole(deps, first, {
    roomId,
    eventId: randomUUID(),
    userId: admin.userId,
    role: "admin",
  });
  expect(promoted.ok).toBe(true);
  const atlas = await agentOf(deps, owner, "Atlas", [sales]);

  const refused = await add(deps, admin, roomId, atlas);

  expect(refused).toEqual({
    ok: false,
    error: {
      code: "members_without_access",
      userIds: [first.userId],
      collections: [{ collectionId: sales, name: "Sales playbook" }],
      hiddenCollectionCount: 0,
    },
  });
});
