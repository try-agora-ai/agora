import { randomUUID } from "node:crypto";
import { toPublicId } from "@agora/contracts";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { holdingWorkspace, startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { ATLAS } from "../../testing/runs.ts";
import { testWorker } from "../../testing/worker.ts";
import { createAgent, editAgent } from "../agents/index.ts";
import {
  addRoomAgent,
  addRoomMember,
  createConversation,
  createRoom,
  deleteConversation,
  findMembership,
  findRoomAgentStatus,
  listAccessEntries,
  listActiveMemberIds,
  listRooms,
} from "../rooms/index.ts";
import { changeCollectionAudience } from "./change-collection-audience.ts";
import { createCollection } from "./create-collection.ts";
import { entryAccess } from "./entry-requirement.ts";
import { getCollection } from "./get-collection.ts";
import { grantAccess } from "./grant-access.ts";
import { linkCollection } from "./link-collection.ts";
import { listGrants } from "./list-grants.ts";
import { previewCollectionAudience } from "./preview-collection-audience.ts";
import { revokeAccess } from "./revoke-access.ts";
import { insertRoomCollection } from "./room-collections.repo.ts";
import { unlinkCollection } from "./unlink-collection.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const linus = { subject: "google-linus", email: "linus@acme.test", name: "Linus" };
const mary = { subject: "google-mary", email: "mary@acme.test", name: "Mary" };
const nina = { subject: "google-nina", email: "nina@acme.test", name: "Nina" };
const olga = { subject: "google-olga", email: "olga@acme.test", name: "Olga" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };

const codeOf = (result: { ok: boolean; error?: { code: string } }) => (result.ok ? "ok" : result.error?.code);

async function newCollection(deps: TestDeps, owner: AuthContext, name: string, audience: "open" | "restricted") {
  const created = await createCollection(deps, owner, { name, audience, items: [] });
  if (!created.ok) throw new Error(created.error.code);
  return created.value.id;
}

async function enter(deps: TestDeps, admin: AuthContext, roomId: string, person: AuthContext) {
  return addRoomMember(deps, admin, { roomId, eventId: randomUUID(), userId: person.userId }, entryAccess);
}

async function newRoom(deps: TestDeps, admin: AuthContext, name: string, people: AuthContext[]) {
  const room = await createRoom(deps, admin, { name });
  if (!room.ok) throw new Error(room.error.code);
  for (const person of people) expect(codeOf(await enter(deps, admin, room.value.id, person))).toBe("ok");
  return room.value;
}

async function generalRoom(deps: TestDeps, owner: AuthContext) {
  const [room] = await listRooms(deps, owner);
  if (!room) throw new Error("Missing default Room");
  return room;
}

async function newAgent(deps: TestDeps, owner: AuthContext, name: string, collectionIds: string[], roomId: string) {
  const agent = await createAgent(deps, owner, { ...ATLAS, name, collectionIds });
  if (!agent.ok) throw new Error(agent.error.code);
  expect(codeOf(await addRoomAgent(deps, owner, { roomId, agentId: agent.value.id, eventId: randomUUID() }))).toBe(
    "ok",
  );
  return agent.value.id;
}

async function statusIn(deps: TestDeps, person: AuthContext, roomId: string) {
  const membership = await deps.db.transaction((tx) => findMembership(tx, person, roomId, person.userId));
  return membership?.status;
}

/** ADR-0082's invariant: the active members of the Room who do not read every Collection it requires. */
async function membersMissingAccess(deps: TestDeps, auth: AuthContext, roomId: string) {
  const userIds = await deps.db.transaction((tx) => listActiveMemberIds(tx, auth, roomId));
  const missing = await entryAccess.missingForEach(deps.db, auth, roomId, userIds);
  return [...missing].filter(([, collections]) => collections.length > 0).map(([userId]) => userId);
}

// fails if: restricting needs no confirmation of who keeps reading, takes a maintainer's or a kept person's access, or
// leaves someone who lost it active in a Room that requires the Collection
it("a maintainer restricts an open Collection: kept people get a grant, the others are suspended where it is required", async () => {
  const deps = makeTestDeps();
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  // Linus joins before Grace: the impact lists people by name, not by when they joined.
  const { auth: lost } = await personIn(deps, owner.workspaceId, linus, "member");
  const { auth: kept } = await personIn(deps, owner.workspaceId, grace, "member");
  const { auth: maintainer } = await personIn(deps, owner.workspaceId, mary, "member");
  // In no Room that requires it: she still loses it, with no Room to be suspended in.
  const { auth: roomless } = await personIn(deps, owner.workspaceId, olga, "member");
  const collectionId = await newCollection(deps, owner, "People policies", "open");
  expect(codeOf(await grantAccess(deps, owner, { collectionId, userId: maintainer.userId, role: "maintainer" }))).toBe(
    "ok",
  );
  const general = await generalRoom(deps, owner);
  for (const person of [kept, lost, maintainer])
    expect(codeOf(await enter(deps, owner, general.id, person))).toBe("ok");
  const agentId = await newAgent(deps, owner, "Iris", [collectionId], general.id);
  // A Room the maintainer is not in: named to nobody who is not, only counted.
  const desk = await newRoom(deps, owner, "Payroll desk", [lost]);
  expect(codeOf(await linkCollection(deps, owner, { roomId: desk.id, eventId: randomUUID(), collectionId }))).toBe(
    "ok",
  );
  // Created after General, named before it: a person's Rooms are listed by name.
  const benefits = await newRoom(deps, owner, "Benefits", [lost, maintainer]);
  expect(codeOf(await linkCollection(deps, owner, { roomId: benefits.id, eventId: randomUUID(), collectionId }))).toBe(
    "ok",
  );
  // A Room that does not require the Collection is not part of its impact.
  await newRoom(deps, owner, "Lunch", [kept, maintainer]);

  const general1 = { id: general.id, name: general.name };
  expect(await previewCollectionAudience(deps, maintainer, collectionId)).toEqual({
    ok: true,
    value: {
      people: [
        { userId: kept.userId, name: "Grace", rooms: [general1], otherRooms: 0 },
        { userId: lost.userId, name: "Linus", rooms: [{ id: benefits.id, name: "Benefits" }, general1], otherRooms: 1 },
        { userId: roomless.userId, name: "Olga", rooms: [], otherRooms: 0 },
      ],
      agents: [{ id: agentId, name: "Iris" }],
    },
  });
  // The Owner is in every Room here, so names them all.
  expect(await previewCollectionAudience(deps, owner, collectionId)).toMatchObject({
    ok: true,
    value: { people: [{ name: "Grace" }, { name: "Linus", otherRooms: 0 }, { name: "Olga" }] },
  });

  expect(
    await changeCollectionAudience(deps, maintainer, {
      collectionId,
      audience: "restricted",
      keepUserIds: [kept.userId],
      removeUserIds: [lost.userId, roomless.userId],
    }),
  ).toEqual({ ok: true, value: { changed: true, kept: 1, suspended: 3, reinstated: 0 } });

  expect(await getCollection(deps, kept, collectionId)).toMatchObject({ ok: true, value: { audience: "restricted" } });
  expect(await getCollection(deps, maintainer, collectionId)).toMatchObject({ ok: true, value: { canManage: true } });
  expect(await getCollection(deps, lost, collectionId)).toEqual({ ok: false, error: { code: "collection_not_found" } });
  expect(await statusIn(deps, lost, general.id)).toBe("suspended");
  expect(await statusIn(deps, lost, desk.id)).toBe("suspended");
  expect(await statusIn(deps, kept, general.id)).toBe("active");
  expect(await statusIn(deps, maintainer, general.id)).toBe("active");
  expect(await findRoomAgentStatus(deps.db, owner, general.id, agentId)).toBe("active");
  const grants = await listGrants(deps, owner, collectionId);
  // The test clock is fixed: both grants share `createdAt`, so their order is not the point.
  expect(grants.ok ? new Map(grants.value.map((grant) => [grant.userId, grant.role])) : grants).toEqual(
    new Map([
      [maintainer.userId, "maintainer"],
      [kept.userId, "reader"],
    ]),
  );
  const { auth: newcomer } = await personIn(deps, owner.workspaceId, nina, "member");
  expect(await getCollection(deps, newcomer, collectionId)).toEqual({
    ok: false,
    error: { code: "collection_not_found" },
  });
  expect(await membersMissingAccess(deps, owner, general.id)).toEqual([]);
  expect(await membersMissingAccess(deps, owner, desk.id)).toEqual([]);
  expect(await statusIn(deps, lost, benefits.id)).toBe("suspended");
  // The audit says who was given access and who lost it; the clock is fixed, so the order is not the point.
  const entries = (await listAccessEntries(deps.db, owner, collectionId))
    .map((entry) => `${entry.type} ${entry.subjectId} by ${entry.actorId}`)
    .sort();
  expect(entries).toEqual(
    [
      `access.granted ${maintainer.userId} by ${owner.userId}`,
      `access.granted ${kept.userId} by ${maintainer.userId}`,
      `access.revoked ${lost.userId} by ${maintainer.userId}`,
      `access.revoked ${roomless.userId} by ${maintainer.userId}`,
    ].sort(),
  );
  // Ids and counts only, and no agent came back.
  const lines = deps.logger.lines;
  expect(lines.filter((line) => line.msg === "access granted").at(-1)).toMatchObject({
    collectionId: toPublicId("collection", collectionId),
    subjectId: toPublicId("user", kept.userId),
    actorId: toPublicId("user", maintainer.userId),
  });
  expect(lines.find((line) => line.msg === "collection audience changed")).toMatchObject({
    collectionId: toPublicId("collection", collectionId),
    workspaceId: toPublicId("workspace", owner.workspaceId),
    actorId: toPublicId("user", maintainer.userId),
    audience: "restricted",
    kept: 1,
  });
  expect(lines.filter((line) => line.msg === "room agent access changed")).toEqual([]);
  expect(JSON.stringify(lines)).not.toContain("People policies");
  // Restricting again changes nothing.
  expect(
    await changeCollectionAudience(deps, owner, {
      collectionId,
      audience: "restricted",
      keepUserIds: [],
      removeUserIds: [],
    }),
  ).toEqual({ ok: true, value: { changed: false, kept: 0, suspended: 0, reinstated: 0 } });
});

// fails if: the impact counts personal conversations, a deleted one included, among the Rooms someone is suspended in,
// so a maintainer learns how many conversations another person keeps (#17), unlike "Used by"
it("the impact counts no personal conversation, kept or deleted, among a person's other Rooms", async () => {
  const deps = makeTestDeps();
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  const { auth: person } = await personIn(deps, owner.workspaceId, linus, "member");
  const collectionId = await newCollection(deps, owner, "People policies", "open");
  for (const deleted of [false, true]) {
    const conversation = await createConversation(deps, person, {});
    if (!conversation.ok) throw new Error(conversation.error.code);
    // No path links a Collection to a conversation today; the row stands for one that would, an agent's included.
    await deps.db.transaction((tx) =>
      insertRoomCollection(tx, person, {
        id: randomUUID(),
        roomId: conversation.value.id,
        collectionId,
        now: new Date(),
      }),
    );
    if (deleted)
      expect(codeOf(await deleteConversation(deps, person, { conversationId: conversation.value.id }))).toBe("ok");
  }

  expect(await previewCollectionAudience(deps, owner, collectionId)).toEqual({
    ok: true,
    value: { people: [{ userId: person.userId, name: "Linus", rooms: [], otherRooms: 0 }], agents: [] },
  });
});

// fails if: someone who did not appear among those kept or removed loses access anyway
it("restricting is refused, changing nothing, when someone who would lose access was not confirmed", async () => {
  const deps = makeTestDeps();
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  const { auth: shown } = await personIn(deps, owner.workspaceId, grace, "member");
  const { auth: unseen } = await personIn(deps, owner.workspaceId, linus, "member");
  const collectionId = await newCollection(deps, owner, "People policies", "open");

  expect(
    await changeCollectionAudience(deps, owner, {
      collectionId,
      audience: "restricted",
      keepUserIds: [owner.userId],
      removeUserIds: [shown.userId],
    }),
  ).toEqual({ ok: false, error: { code: "audience_impact_changed" } });
  expect(await getCollection(deps, unseen, collectionId)).toMatchObject({ ok: true, value: { audience: "open" } });
  expect(await getCollection(deps, shown, collectionId)).toMatchObject({ ok: true, value: { audience: "open" } });
  expect(await listGrants(deps, owner, collectionId)).toEqual({ ok: true, value: [] });
});

// fails if: a reader changes or previews the audience, or anyone learns of a Collection they cannot see
it("a reader is refused; whoever cannot see the Collection, in this workspace or another, gets not found", async () => {
  const deps = makeTestDeps();
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  const { auth: reader } = await personIn(deps, owner.workspaceId, grace, "member");
  const { auth: foreign } = await ownerOfNewWorkspace(deps, bob, "Globex");
  const open = await newCollection(deps, owner, "People policies", "open");
  const restricted = await newCollection(deps, owner, "Payroll", "restricted");
  const toOpen = { audience: "open" as const };

  expect(await previewCollectionAudience(deps, reader, open)).toEqual({ ok: false, error: { code: "forbidden" } });
  expect(
    await changeCollectionAudience(deps, reader, {
      collectionId: open,
      audience: "restricted",
      keepUserIds: [],
      removeUserIds: [reader.userId],
    }),
  ).toEqual({ ok: false, error: { code: "forbidden" } });
  expect(await previewCollectionAudience(deps, reader, restricted)).toEqual({
    ok: false,
    error: { code: "collection_not_found" },
  });
  expect(await changeCollectionAudience(deps, reader, { collectionId: restricted, ...toOpen })).toEqual({
    ok: false,
    error: { code: "collection_not_found" },
  });
  expect(await previewCollectionAudience(deps, foreign, open)).toEqual({
    ok: false,
    error: { code: "collection_not_found" },
  });
  expect(await changeCollectionAudience(deps, foreign, { collectionId: restricted, ...toOpen })).toEqual({
    ok: false,
    error: { code: "collection_not_found" },
  });
  expect(await getCollection(deps, reader, restricted)).toEqual({ ok: false, error: { code: "collection_not_found" } });
  expect(await getCollection(deps, owner, open)).toMatchObject({ ok: true, value: { audience: "open" } });
});

// fails if: opening fabricates grants, leaves out who joins later, or keeps waiting a member or an agent it completes
it("opening a restricted Collection lets everyone read it without grants and brings back members and agents", async () => {
  const deps = makeTestDeps();
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  const { auth: reader } = await personIn(deps, owner.workspaceId, grace, "member");
  const { auth: revoked } = await personIn(deps, owner.workspaceId, linus, "member");
  const collectionId = await newCollection(deps, owner, "Payroll", "restricted");
  expect(codeOf(await grantAccess(deps, owner, { collectionId, userId: revoked.userId }))).toBe("ok");
  const general = await generalRoom(deps, owner);
  for (const person of [reader, revoked]) expect(codeOf(await enter(deps, owner, general.id, person))).toBe("ok");
  const agentId = await newAgent(deps, owner, "Iris", [], general.id);
  expect(codeOf(await editAgent(deps, owner, agentId, { ...ATLAS, name: "Iris", collectionIds: [collectionId] }))).toBe(
    "ok",
  );
  expect(await findRoomAgentStatus(deps.db, owner, general.id, agentId)).toBe("suspended");
  const pricing = await newRoom(deps, owner, "Pricing", [revoked]);
  expect(codeOf(await linkCollection(deps, owner, { roomId: pricing.id, eventId: randomUUID(), collectionId }))).toBe(
    "ok",
  );
  expect(await revokeAccess(deps, owner, { collectionId, userId: revoked.userId })).toEqual({
    ok: true,
    value: { revoked: true, suspended: 1 },
  });

  // Restricted already: nobody would lose it, and the agents that know it are named.
  expect(await previewCollectionAudience(deps, owner, collectionId)).toEqual({
    ok: true,
    value: { people: [], agents: [{ id: agentId, name: "Iris" }] },
  });

  expect(await changeCollectionAudience(deps, owner, { collectionId, audience: "open" })).toEqual({
    ok: true,
    value: { changed: true, kept: 0, suspended: 0, reinstated: 1 },
  });
  expect(deps.logger.lines.find((line) => line.msg === "collection audience changed")).toMatchObject({
    audience: "open",
    kept: 0,
  });
  expect(deps.logger.lines.filter((line) => line.msg === "room agent access changed").at(-1)).toMatchObject({
    agentId: toPublicId("agent", agentId),
    result: "agent_reinstated",
  });

  expect(await statusIn(deps, revoked, pricing.id)).toBe("active");
  expect(await findRoomAgentStatus(deps.db, owner, general.id, agentId)).toBe("active");
  expect(await getCollection(deps, reader, collectionId)).toMatchObject({ ok: true, value: { audience: "open" } });
  const { auth: newcomer } = await personIn(deps, owner.workspaceId, nina, "member");
  expect(await getCollection(deps, newcomer, collectionId)).toMatchObject({ ok: true, value: { audience: "open" } });
  expect(await listGrants(deps, owner, collectionId)).toEqual({ ok: true, value: [] });
  expect(await membersMissingAccess(deps, owner, general.id)).toEqual([]);
  expect(await changeCollectionAudience(deps, owner, { collectionId, audience: "open" })).toEqual({
    ok: true,
    value: { changed: false, kept: 0, suspended: 0, reinstated: 0 },
  });
});

// fails if: restricting while an agent edit, an entry and grants are in progress leaves an active member of a Room
// unable to read what it requires, or two of them deadlock (40P01 would reject one of the promises)
it.each(["first", "last"])(
  "restricting while agents, entries and grants change, the audience change %s: no leak and no deadlock",
  async (place) => {
    const deps = makeTestDeps();
    const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
    const { auth: grace1 } = await personIn(deps, owner.workspaceId, grace, "member");
    const { auth: linus1 } = await personIn(deps, owner.workspaceId, linus, "member");
    const collectionId = await newCollection(deps, owner, "People policies", "open");
    const other = await newCollection(deps, owner, "Payroll", "restricted");
    const general = await generalRoom(deps, owner);
    for (const person of [grace1, linus1]) expect(codeOf(await enter(deps, owner, general.id, person))).toBe("ok");
    const iris = await newAgent(deps, owner, "Iris", [], general.id);
    const pricing = await newRoom(deps, owner, "Pricing", [linus1]);
    expect(codeOf(await linkCollection(deps, owner, { roomId: pricing.id, eventId: randomUUID(), collectionId }))).toBe(
      "ok",
    );
    const restrict = () =>
      changeCollectionAudience(deps, owner, {
        collectionId,
        audience: "restricted",
        keepUserIds: [],
        removeUserIds: [grace1.userId, linus1.userId],
      });
    const others = [
      () => editAgent(deps, owner, iris, { ...ATLAS, name: "Iris", collectionIds: [collectionId] }),
      () => enter(deps, owner, pricing.id, grace1),
      () => grantAccess(deps, owner, { collectionId: other, userId: linus1.userId }),
    ];
    const order = place === "first" ? [restrict, ...others] : [...others, restrict];

    const pending = await holdingWorkspace(owner.workspaceId, async () => {
      const started = [];
      for (const [index, operation] of order.entries())
        started.push((await startAndWait<{ ok: boolean }>(index + 1, operation)).pending);
      return started;
    });
    const results = await Promise.all(pending);

    expect(results.map(codeOf).filter((code) => code !== "ok" && code !== "missing_access")).toEqual([]);
    expect(await getCollection(deps, owner, collectionId)).toMatchObject({
      ok: true,
      value: { audience: "restricted" },
    });
    expect(await membersMissingAccess(deps, owner, general.id)).toEqual([]);
    expect(await membersMissingAccess(deps, owner, pricing.id)).toEqual([]);
    expect(await statusIn(deps, linus1, pricing.id)).toBe("suspended");
  },
);

/** Runs `race` while a test connection holds the person's grant to the Collection `FOR UPDATE`. */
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

// fails if: restricting holds the Collection before the Rooms, so an unlink that took the Room and waits for the
// Collection deadlocks with the suspension it writes there (40P01 would reject one of the promises)
it("restricting while an admin unlinks it from a Room where someone loses access: no deadlock", async () => {
  const deps = makeTestDeps();
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  const { auth: lost } = await personIn(deps, owner.workspaceId, grace, "member");
  const { auth: maintainer } = await personIn(deps, owner.workspaceId, mary, "member");
  const collectionId = await newCollection(deps, owner, "People policies", "open");
  expect(codeOf(await grantAccess(deps, owner, { collectionId, userId: maintainer.userId, role: "maintainer" }))).toBe(
    "ok",
  );
  const pricing = await newRoom(deps, owner, "Pricing", [lost, maintainer]);
  expect(codeOf(await linkCollection(deps, owner, { roomId: pricing.id, eventId: randomUUID(), collectionId }))).toBe(
    "ok",
  );

  // The change holds what it locks before the grants and waits on one; the unlink then comes for the Room.
  const pending = await holdingGrant(collectionId, maintainer.userId, async () => {
    const restricting = await startAndWait(1, () =>
      changeCollectionAudience(deps, owner, {
        collectionId,
        audience: "restricted",
        keepUserIds: [],
        removeUserIds: [lost.userId],
      }),
    );
    const unlinking = await startAndWait(2, () =>
      unlinkCollection(deps, owner, { roomId: pricing.id, eventId: randomUUID(), collectionId }),
    );
    return [restricting.pending, unlinking.pending] as const;
  });
  const [restricted, unlinked] = await Promise.all(pending);

  expect(restricted).toEqual({ ok: true, value: { changed: true, kept: 0, suspended: 1, reinstated: 0 } });
  expect(codeOf(unlinked)).toBe("ok");
  expect(await membersMissingAccess(deps, owner, pricing.id)).toEqual([]);
});
