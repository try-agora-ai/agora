import { randomUUID } from "node:crypto";
import { toPublicId } from "@agora/contracts";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Clock } from "../../platform/clock.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { holdingRoom, startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { ATLAS } from "../../testing/runs.ts";
import { testWorker } from "../../testing/worker.ts";
import { archiveAgent, createAgent, editAgent, restoreAgent } from "../agents/index.ts";
import { findActiveRoles } from "../identity/index.ts";
import { missingCollections } from "../policy/index.ts";
import {
  addRoomAgent,
  addRoomMember,
  createRoom,
  findRoomAgentStatus,
  listActiveMemberIds,
  listRoomAgentIds,
  listRoomEvents,
  postMessage,
  removeFromWorkspace,
  removeRoomAgent,
  removeRoomMember,
} from "../rooms/index.ts";
import { agentReturns } from "./agent-return.ts";
import { createCollection } from "./create-collection.ts";
import { entryAccess } from "./entry-requirement.ts";
import { grantAccess } from "./grant-access.ts";
import { findGrantedCollectionIds } from "./grants.repo.ts";
import { readableCollections } from "./readable-collections.ts";
import { removeCollection } from "./remove-collection.ts";
import { renameCollection } from "./rename-collection.ts";
import { requestAgentAccess } from "./request-agent-access.ts";
import { revokeAccess } from "./revoke-access.ts";
import { listAgentRoomCollectionIds, listRoomCollectionRecords } from "./room-collections.repo.ts";

// #757 (ADR-0082): an agent suspended in a Room comes back in the transaction that makes it true that every active
// member reads all it knows: the grant that was missing, or the departure of the member who did not read it.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };
const cal = { subject: "google-cal", email: "cal@acme.test", name: "Cal" };
const dee = { subject: "google-dee", email: "dee@acme.test", name: "Dee" };

/** Deps whose clock moves a second at each reading, so what is made later has a later id. */
function newDeps(): TestDeps {
  let now = new Date("2026-11-02T10:00:00.000Z").getTime();
  const clock: Clock = {
    now: () => {
      now += 1_000;
      return new Date(now);
    },
  };
  return makeTestDeps({ clock });
}

async function collectionOf(deps: TestDeps, owner: AuthContext, name: string) {
  const created = await createCollection(deps, owner, { name, items: [] });
  if (!created.ok) throw new Error(created.error.code);
  return created.value.id;
}

async function roomOf(deps: TestDeps, owner: AuthContext, name: string, members: AuthContext[] = []) {
  const room = await createRoom(deps, owner, { name });
  if (!room.ok) throw new Error(room.error.code);
  for (const member of members) {
    const added = await addRoomMember(
      deps,
      owner,
      { roomId: room.value.id, eventId: randomUUID(), userId: member.userId },
      entryAccess,
    );
    if (!added.ok) throw new Error(added.error.code);
  }
  return room.value.id;
}

const knowing = (deps: TestDeps, owner: AuthContext, agentId: string, collectionIds: string[]) =>
  editAgent(deps, owner, agentId, { ...ATLAS, collectionIds });

/**
 * Ada's workspace with Sales playbook and Pricing, Cal and Dee as members who read neither, and Atlas knowing nothing
 * in Deals (Ada, Cal and Dee). Editing it to know Pricing suspends it there.
 */
async function suspendedInDeals(deps: TestDeps) {
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  const member = (await personIn(deps, owner.workspaceId, cal, "member")).auth;
  const other = (await personIn(deps, owner.workspaceId, dee, "member")).auth;
  const sales = await collectionOf(deps, owner, "Sales playbook");
  const pricing = await collectionOf(deps, owner, "Pricing");
  const atlas = await createAgent(deps, owner, { ...ATLAS, collectionIds: [] });
  if (!atlas.ok) throw new Error(atlas.error.code);
  const agentId = atlas.value.id;
  const deals = await roomOf(deps, owner, "Deals", [member, other]);
  expect((await addRoomAgent(deps, owner, { roomId: deals, eventId: randomUUID(), agentId })).ok).toBe(true);
  expect((await knowing(deps, owner, agentId, [pricing])).ok).toBe(true);
  expect(await findRoomAgentStatus(deps.db, owner, deals, agentId)).toBe("suspended");
  return { owner, member, other, sales, pricing, agentId, deals };
}

async function lastSeq(deps: TestDeps, viewer: AuthContext, roomId: string) {
  const page = await listRoomEvents(deps, viewer, { roomId, limit: 1 });
  if (!page.ok) throw new Error(page.error.code);
  return page.value.events.at(-1)?.seq ?? 0;
}

async function eventsAfter(deps: TestDeps, viewer: AuthContext, roomId: string, after: number) {
  const page = await listRoomEvents({ ...deps, readableCollections }, viewer, { roomId, after, limit: 50 });
  if (!page.ok) throw new Error(page.error.code);
  return page.value.events.map((event) => {
    if (event.type === "collection.added") return [event.type, event.payload.name, event.payload.agentId];
    if (event.type === "agent.reinstated") return [event.type, event.payload.name, event.author];
    return [event.type];
  });
}

const collectionsIn = async (deps: TestDeps, owner: AuthContext, roomId: string) =>
  (await listRoomCollectionRecords(deps.db, owner, roomId)).map((record) => record.collectionId);

const grant = (deps: TestDeps, owner: AuthContext, collectionId: string, person: AuthContext) =>
  grantAccess(deps, owner, { collectionId, userId: person.userId });

const leaves = (deps: TestDeps, person: AuthContext, roomId: string) =>
  removeRoomMember(deps, person, { roomId, eventId: randomUUID(), userId: person.userId }, agentReturns);

// fails if: removed knowledge is brought back, or still prevents the restored agent from returning without its grants
it.each([true, false])(
  "a restored agent ignores knowledge removed while archived (old grants: %s)",
  async (oldGrants) => {
    const deps = newDeps();
    const { owner, member, other, pricing, agentId, deals } = await suspendedInDeals(deps);
    const retired = await collectionOf(deps, owner, "Retired knowledge");
    expect((await knowing(deps, owner, agentId, [pricing, retired])).ok).toBe(true);
    if (oldGrants) {
      await grant(deps, owner, retired, member);
      await grant(deps, owner, retired, other);
    }
    expect((await archiveAgent(deps, owner, agentId)).ok).toBe(true);
    expect((await removeCollection(deps, owner, retired)).ok).toBe(true);
    expect((await restoreAgent(deps, owner, agentId, {})).ok).toBe(true);
    const seq = await lastSeq(deps, owner, deals);

    await grant(deps, owner, pricing, member);
    await grant(deps, owner, pricing, other);

    expect(await findRoomAgentStatus(deps.db, owner, deals, agentId)).toBe("active");
    expect(await collectionsIn(deps, owner, deals)).toEqual([pricing]);
    expect(await eventsAfter(deps, owner, deals, seq)).toEqual([
      ["agent.reinstated", "Atlas", { type: "user", id: owner.userId }],
      ["collection.added", "Pricing", agentId],
    ]);
    const newcomer = (await personIn(deps, owner.workspaceId, bob, "member")).auth;
    await grant(deps, owner, pricing, newcomer);
    expect(
      (
        await addRoomMember(
          deps,
          owner,
          {
            roomId: deals,
            eventId: randomUUID(),
            userId: newcomer.userId,
          },
          entryAccess,
        )
      ).ok,
    ).toBe(true);
  },
);

// fails if: changes without a Room-lock callback cease to work when preparing a Collection change
it("renaming a Collection still works without preparing a Room return", async () => {
  const deps = newDeps();
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  const collection = await collectionOf(deps, owner, "Before");
  expect(await renameCollection(deps, owner, collection, "After")).toEqual({ ok: true, value: { renamed: true } });
});

// fails if: a caller without the optional Library port cannot remove a member from a Room
it("a Room departure without the return port preserves the departure behavior", async () => {
  const deps = newDeps();
  const { owner, other, deals } = await suspendedInDeals(deps);
  expect((await removeRoomMember(deps, owner, { roomId: deals, eventId: randomUUID(), userId: other.userId })).ok).toBe(
    true,
  );
});

// fails if: a caller without the optional Library port cannot remove a member from the workspace
it("a workspace departure without the return port preserves the departure behavior", async () => {
  const deps = newDeps();
  const { owner, other } = await suspendedInDeals(deps);
  expect((await removeFromWorkspace(deps, owner, { userId: other.userId })).ok).toBe(true);
});

// fails if: the departure announces only member.removed, leaving followers unaware of the agent and its Collections
it("a Room departure announces the last event of the returned agent after the commit", async () => {
  const deps = newDeps();
  const { owner, member, other, pricing, deals } = await suspendedInDeals(deps);
  await grant(deps, owner, pricing, member);
  const published: string[] = [];
  const spying = {
    ...deps,
    redis: {
      ...deps.redis,
      async publish(channel: string, message: string) {
        published.push(message);
        await deps.redis.publish(channel, message);
      },
    },
  };
  expect((await leaves(spying, other, deals)).ok).toBe(true);
  const seq = await lastSeq(deps, owner, deals);
  expect(published.some((message) => message.includes(deals) && message.includes(`"seq":${seq}`))).toBe(true);
});

/** ADR-0082: no active agent keeps a Collection an active member does not read. */
async function expectEveryoneReads(deps: TestDeps, owner: AuthContext, roomId: string) {
  const members = await deps.db.transaction((tx) => listActiveMemberIds(tx, owner, roomId));
  const roles = await findActiveRoles(deps.db, owner, members);
  for (const agentId of await listRoomAgentIds(deps.db, owner, roomId)) {
    const kept = await listAgentRoomCollectionIds(deps.db, owner, roomId, agentId);
    for (const userId of members) {
      const facts = {
        role: roles.get(userId) ?? null,
        grantedCollectionIds: await findGrantedCollectionIds(deps.db, owner, userId),
      };
      expect(missingCollections(facts, kept)).toEqual([]);
    }
  }
}

// fails if: the grant that was missing does not bring the agent back, with its Collections, or the event is not by who
// granted
it("the last grant an agent lacked brings it back in its Room, with what it knows", async () => {
  const deps = newDeps();
  const { owner, member, other, pricing, agentId, deals } = await suspendedInDeals(deps);
  await grant(deps, owner, pricing, member);
  expect(await findRoomAgentStatus(deps.db, owner, deals, agentId)).toBe("suspended");
  const seq = await lastSeq(deps, owner, deals);

  expect((await grant(deps, owner, pricing, other)).ok).toBe(true);

  expect(await findRoomAgentStatus(deps.db, owner, deals, agentId)).toBe("active");
  expect(await eventsAfter(deps, owner, deals, seq)).toEqual([
    ["agent.reinstated", "Atlas", { type: "user", id: owner.userId }],
    ["collection.added", "Pricing", agentId],
  ]);
  expect(await collectionsIn(deps, owner, deals)).toEqual([pricing]);
  await expectEveryoneReads(deps, owner, deals);
});

// fails if: a grant brings the agent back while another member, or another Collection, is still lacking
it("a grant leaves the agent suspended while someone still lacks something it knows", async () => {
  const deps = newDeps();
  const { owner, member, other, sales, pricing, agentId, deals } = await suspendedInDeals(deps);
  expect((await knowing(deps, owner, agentId, [sales, pricing])).ok).toBe(true);

  await grant(deps, owner, pricing, member);
  await grant(deps, owner, sales, member);
  await grant(deps, owner, pricing, other);
  expect(await findRoomAgentStatus(deps.db, owner, deals, agentId)).toBe("suspended");
  expect(await collectionsIn(deps, owner, deals)).toEqual([]);

  await grant(deps, owner, sales, other);
  expect(await findRoomAgentStatus(deps.db, owner, deals, agentId)).toBe("active");
  expect((await collectionsIn(deps, owner, deals)).sort()).toEqual([sales, pricing].sort());
});

// fails if: the grant looks only at Rooms that require the Collection, or brings back an agent in a Room it did not
// change anything for
it("a grant brings the agent back in each Room it completes, and only there", async () => {
  const deps = newDeps();
  const { owner, member, other, pricing, agentId, deals } = await suspendedInDeals(deps);
  const justCal = await roomOf(deps, owner, "Just Cal", [member]);
  expect((await addRoomAgent(deps, owner, { roomId: justCal, eventId: randomUUID(), agentId })).ok).toBe(false);
  const later = await roomOf(deps, owner, "Later", [member]);
  // In the Room before it knew Pricing: added, then suspended by an edit.
  expect((await knowing(deps, owner, agentId, [])).ok).toBe(true);
  expect((await addRoomAgent(deps, owner, { roomId: later, eventId: randomUUID(), agentId })).ok).toBe(true);
  expect((await knowing(deps, owner, agentId, [pricing])).ok).toBe(true);
  expect(await findRoomAgentStatus(deps.db, owner, later, agentId)).toBe("suspended");

  await grant(deps, owner, pricing, member);

  expect(await findRoomAgentStatus(deps.db, owner, later, agentId)).toBe("active");
  expect(await findRoomAgentStatus(deps.db, owner, deals, agentId)).toBe("suspended");
  await grant(deps, owner, pricing, other);
  expect(await findRoomAgentStatus(deps.db, owner, deals, agentId)).toBe("active");
});

// fails if: a grant writes again in a Room when it changes nothing, or a resent grant counts as a return
it("a grant to someone who already has it brings nobody back and writes nothing", async () => {
  const deps = newDeps();
  const { owner, member, pricing, deals } = await suspendedInDeals(deps);
  await grant(deps, owner, pricing, member);
  const seq = await lastSeq(deps, owner, deals);

  expect((await grant(deps, owner, pricing, member)).ok).toBe(true);

  expect(await lastSeq(deps, owner, deals)).toBe(seq);
});

// fails if: an archived agent comes back to a Room, though nothing can mention it
it("a grant does not bring back an archived agent", async () => {
  const deps = newDeps();
  const { owner, member, other, pricing, agentId, deals } = await suspendedInDeals(deps);
  expect((await archiveAgent(deps, owner, agentId)).ok).toBe(true);

  await grant(deps, owner, pricing, member);
  await grant(deps, owner, pricing, other);

  expect(await findRoomAgentStatus(deps.db, owner, deals, agentId)).toBe("suspended");
  expect(await collectionsIn(deps, owner, deals)).toEqual([]);
});

// fails if: the return is not mentionable again
it("an agent back in its Room can be mentioned again", async () => {
  const deps = newDeps();
  const { owner, member, other, pricing, agentId, deals } = await suspendedInDeals(deps);
  const mention = () =>
    postMessage(deps, owner, {
      roomId: deals,
      eventId: randomUUID(),
      text: "@Atlas hello",
      mentions: [{ type: "agent", id: agentId }],
    });
  expect((await mention()).ok).toBe(false);

  await grant(deps, owner, pricing, member);
  await grant(deps, owner, pricing, other);

  expect((await mention()).ok).toBe(true);
});

// fails if: the grant reads what the agent knows before the edit in progress ends, and brings back what the edit took
// out; the agent would keep a Collection it no longer knows, or a member would read what they should not
it("a grant waiting behind an edit in progress brings back what the edit left", async () => {
  const deps = newDeps();
  const { owner, member, other, sales, pricing, agentId, deals } = await suspendedInDeals(deps);
  await grant(deps, owner, pricing, member);

  const { editing, granting } = await holdingRoom(deals, async () => {
    const editing = await startAndWait(1, () => knowing(deps, owner, agentId, [sales]));
    const granting = await startAndWait(2, () => grant(deps, owner, pricing, other));
    return { editing, granting };
  });
  expect((await editing.pending).ok).toBe(true);
  expect((await granting.pending).ok).toBe(true);

  // Atlas now knows Sales playbook, which neither Cal nor Dee reads: the grant to Pricing brings nothing back.
  expect(await findRoomAgentStatus(deps.db, owner, deals, agentId)).toBe("suspended");
  expect(await collectionsIn(deps, owner, deals)).toEqual([]);
});

// fails if: an edit waiting behind a grant decides on grants read before it: the agent stays out, or a Collection
// nobody granted comes in
it("an edit waiting behind the grant that brought the agent back decides on what is true after it", async () => {
  const deps = newDeps();
  const { owner, member, other, sales, pricing, agentId, deals } = await suspendedInDeals(deps);
  await grant(deps, owner, pricing, member);

  const { granting, editing } = await holdingRoom(deals, async () => {
    const granting = await startAndWait(1, () => grant(deps, owner, pricing, other));
    const editing = await startAndWait(2, () => knowing(deps, owner, agentId, [pricing, sales]));
    return { granting, editing };
  });
  expect((await granting.pending).ok).toBe(true);
  expect((await editing.pending).ok).toBe(true);

  expect(await findRoomAgentStatus(deps.db, owner, deals, agentId)).toBe("suspended");
  expect(await collectionsIn(deps, owner, deals)).toEqual([]);
  await expectEveryoneReads(deps, owner, deals);
});

// fails if: an edit that waited for a Room writes there though the agent has just left it
it("an edit that waited for a Room skips it when the agent has just left it", async () => {
  const deps = newDeps();
  const { owner, sales, agentId, deals } = await suspendedInDeals(deps);

  const { editing, removing } = await holdingRoom(deals, async () => {
    const editing = await startAndWait(1, () => knowing(deps, owner, agentId, [sales]));
    const removing = await startAndWait(2, () =>
      removeRoomAgent(deps, owner, { roomId: deals, eventId: randomUUID(), agentId }),
    );
    return { editing, removing };
  });
  expect((await editing.pending).ok).toBe(true);
  expect((await removing.pending).ok).toBe(true);

  expect(await findRoomAgentStatus(deps.db, owner, deals, agentId)).toBeUndefined();
  expect(await collectionsIn(deps, owner, deals)).toEqual([]);
});

// fails if: the return reads Dee's grant while it is being revoked: the agent comes back with a Collection Dee no
// longer reads
it("a grant waiting behind a revoke of what the agent also needs does not bring it back", async () => {
  const deps = newDeps();
  const { owner, member, other, sales, pricing, agentId, deals } = await suspendedInDeals(deps);
  expect((await knowing(deps, owner, agentId, [sales, pricing])).ok).toBe(true);
  await grant(deps, owner, sales, member);
  await grant(deps, owner, sales, other);
  await grant(deps, owner, pricing, member);

  const holder = await testWorker().db.$client.connect();
  let results: Array<{ ok: boolean }>;
  try {
    await holder.query("begin");
    await holder.query("select id from collection where id = $1 for update", [sales]);
    const revoking = await startAndWait(1, () =>
      revokeAccess(deps, owner, { collectionId: sales, userId: other.userId }),
    );
    const granting = await startAndWait(2, () => grant(deps, owner, pricing, other));
    await holder.query("rollback");
    results = await Promise.all([revoking.pending, granting.pending]);
  } finally {
    holder.release();
  }

  expect(results.map((one) => one.ok)).toEqual([true, true]);
  expect(await findRoomAgentStatus(deps.db, owner, deals, agentId)).toBe("suspended");
  await expectEveryoneReads(deps, owner, deals);
});

// fails if: a grant holds its person's grants and then asks for the others', out of id order: with another grant doing
// the same for the other person in another Room, each waits for the other
it("two grants that each complete a Room finish, with no deadlock", async () => {
  const deps = newDeps();
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  const first = (await personIn(deps, owner.workspaceId, cal, "member")).auth;
  const second = (await personIn(deps, owner.workspaceId, dee, "member")).auth;
  const a = await collectionOf(deps, owner, "A");
  const b = await collectionOf(deps, owner, "B");
  const atlas = await createAgent(deps, owner, { ...ATLAS, collectionIds: [] });
  if (!atlas.ok) throw new Error(atlas.error.code);
  const agentId = atlas.value.id;
  // Each already reads one; in both Rooms, the agent lacks one grant of each.
  await grant(deps, owner, a, second);
  await grant(deps, owner, b, first);
  const rooms = [await roomOf(deps, owner, "One", [first, second]), await roomOf(deps, owner, "Two", [first, second])];
  for (const roomId of rooms) {
    expect((await addRoomAgent(deps, owner, { roomId, eventId: randomUUID(), agentId })).ok).toBe(true);
  }
  expect((await knowing(deps, owner, agentId, [a, b])).ok).toBe(true);

  const results = await Promise.all([grant(deps, owner, a, first), grant(deps, owner, b, second)]);

  expect(results.map((one) => one.ok)).toEqual([true, true]);
  for (const roomId of rooms) expect(await findRoomAgentStatus(deps.db, owner, roomId, agentId)).toBe("active");
});

// fails if: the return takes the recipient's grants before the others, or out of id order: it would hold one while a change of
// another of the same person's waited for it, and that change waits for the one it holds
it("a grant takes every grant it reads for a return in one ordered pass", async () => {
  const deps = newDeps();
  const { owner, member, other, sales, pricing, deals, agentId } = await suspendedInDeals(deps);
  await grant(deps, owner, sales, other);
  await grant(deps, owner, pricing, other);
  const grantOf = async (collectionId: string, person: AuthContext) => {
    const { rows } = await testWorker().db.$client.query<{ id: string }>(
      "select id from collection_grant where collection_id = $1 and user_id = $2",
      [collectionId, person.userId],
    );
    return rows[0]?.id;
  };
  const [smaller, larger] = [await grantOf(sales, other), await grantOf(pricing, other)];
  const changing = await testWorker().db.$client.connect();
  let granting: { pending: ReturnType<typeof grantAccess> } | undefined;
  let largerTaken: unknown;
  try {
    await changing.query("begin");
    await changing.query("set local lock_timeout = '3s'");
    await changing.query("select id from collection_grant where id = $1 for update", [smaller]);
    granting = await startAndWait(1, () => grant(deps, owner, pricing, member));
    // The grant waits for the smaller holding no other: this change takes the larger too.
    largerTaken = await changing.query("select id from collection_grant where id = $1 for update", [larger]).then(
      () => "taken",
      (error: Error) => error.message,
    );
  } finally {
    await changing.query("rollback");
    changing.release();
  }

  expect(largerTaken).toBe("taken");
  expect((await granting?.pending)?.ok).toBe(true);
  expect(await findRoomAgentStatus(deps.db, owner, deals, agentId)).toBe("active");
});

// fails if: the member who was the last one lacking leaves, and the agent stays suspended
it("the departure of the last member who did not read brings the agent back", async () => {
  const deps = newDeps();
  const { owner, member, other, pricing, agentId, deals } = await suspendedInDeals(deps);
  await grant(deps, owner, pricing, member);
  const seq = await lastSeq(deps, owner, deals);

  expect((await leaves(deps, other, deals)).ok).toBe(true);

  expect(await findRoomAgentStatus(deps.db, owner, deals, agentId)).toBe("active");
  expect(await eventsAfter(deps, owner, deals, seq)).toEqual([
    ["member.removed"],
    ["agent.reinstated", "Atlas", { type: "user", id: other.userId }],
    ["collection.added", "Pricing", agentId],
  ]);
  await expectEveryoneReads(deps, owner, deals);
});

// fails if: the departure brings the agent back while another member still does not read
it("a departure leaves the agent suspended while another member does not read", async () => {
  const deps = newDeps();
  const { owner, other, agentId, deals } = await suspendedInDeals(deps);

  expect((await leaves(deps, other, deals)).ok).toBe(true);

  expect(await findRoomAgentStatus(deps.db, owner, deals, agentId)).toBe("suspended");
});

// fails if: a person removed by an admin is not a departure for the agent's return
it("an admin removing the last member who did not read brings the agent back", async () => {
  const deps = newDeps();
  const { owner, member, other, pricing, agentId, deals } = await suspendedInDeals(deps);
  await grant(deps, owner, pricing, member);

  const removed = await removeRoomMember(
    deps,
    owner,
    { roomId: deals, eventId: randomUUID(), userId: other.userId },
    agentReturns,
  );

  expect(removed.ok).toBe(true);
  expect(await findRoomAgentStatus(deps.db, owner, deals, agentId)).toBe("active");
});

// fails if: a resent departure brings anything back or writes again
it("a resent departure writes nothing more", async () => {
  const deps = newDeps();
  const { owner, member, other, pricing, deals } = await suspendedInDeals(deps);
  await grant(deps, owner, pricing, member);
  const input = { roomId: deals, eventId: randomUUID(), userId: other.userId };
  await removeRoomMember(deps, owner, input, agentReturns);
  const seq = await lastSeq(deps, owner, deals);

  const again = await removeRoomMember(deps, owner, input, agentReturns);

  expect(again.ok).toBe(true);
  expect(await lastSeq(deps, owner, deals)).toBe(seq);
});

// fails if: leaving the workspace, which leaves every Room, does not count as a departure in each of them
it("leaving the workspace brings the agent back in each Room the person was the last one lacking", async () => {
  const deps = newDeps();
  const { owner, member, other, pricing, agentId, deals } = await suspendedInDeals(deps);
  await grant(deps, owner, pricing, member);

  const removed = await removeFromWorkspace(deps, owner, { userId: other.userId }, agentReturns);

  expect(removed.ok).toBe(true);
  expect(await findRoomAgentStatus(deps.db, owner, deals, agentId)).toBe("active");
  await expectEveryoneReads(deps, owner, deals);
});

// fails if: other readers of the Room are not told about what the return wrote after the departure's own event
it("a return is announced with the Room's last seq, after the commit", async () => {
  const deps = newDeps();
  const { owner, member, other, pricing, deals } = await suspendedInDeals(deps);
  await grant(deps, owner, pricing, member);
  const published: string[] = [];
  const spying = {
    ...deps,
    redis: {
      ...deps.redis,
      async publish(channel: string, message: string) {
        published.push(message);
        await deps.redis.publish(channel, message);
      },
    },
  };

  await grantAccess(spying, owner, { collectionId: pricing, userId: other.userId });

  const seq = await lastSeq(deps, owner, deals);
  expect(published.some((message) => message.includes(`"seq":${seq}`))).toBe(true);
});

// fails if: the return is not logged by result, or the line carries a name
it("a return is logged by result, with ids and no name", async () => {
  const deps = newDeps();
  const { owner, member, other, pricing, agentId, deals } = await suspendedInDeals(deps);
  await grant(deps, owner, pricing, member);

  await grant(deps, owner, pricing, other);

  const lines = deps.logger.lines.filter((line) => line.msg === "room agent access changed");
  expect(lines.at(-1)?.result).toBe("agent_reinstated");
  expect(lines.at(-1)?.roomId).toBe(toPublicId("room", deals));
  expect(lines.at(-1)?.agentId).toBe(toPublicId("agent", agentId));
  expect(lines.at(-1)?.actorId).toBe(toPublicId("user", owner.userId));
  expect(lines.at(-1)?.seq).toBe(await lastSeq(deps, owner, deals));
  expect(JSON.stringify(deps.logger.lines)).not.toContain("Atlas");
  expect(JSON.stringify(deps.logger.lines)).not.toContain("Pricing");
});

// fails if: a workspace's grant reaches an agent of another, or a person of another workspace gets anything
it("a grant brings back only the agents of its own workspace", async () => {
  const deps = newDeps();
  const { owner, member, other, pricing, agentId, deals } = await suspendedInDeals(deps);
  const { auth: stranger } = await ownerOfNewWorkspace(deps, bob);
  await grant(deps, owner, pricing, member);

  expect(await grantAccess(deps, stranger, { collectionId: pricing, userId: other.userId })).toEqual({
    ok: false,
    error: { code: "collection_not_found" },
  });

  expect(await findRoomAgentStatus(deps.db, owner, deals, agentId)).toBe("suspended");
});

// fails if: what the agent knows, or the Room's content, reaches the Owners other than as the Collections' names
it("Request access of a suspended agent emails the Owners, with no content of the Room", async () => {
  const deps = newDeps();
  const { owner, member, agentId, deals } = await suspendedInDeals(deps);
  const canary = "canary-of-the-room";
  expect((await postMessage(deps, owner, { roomId: deals, eventId: randomUUID(), text: canary })).ok).toBe(true);

  const asked = await requestAgentAccess(deps, member, { agentId, eventId: randomUUID() });

  expect(asked.ok && asked.value.requested).toBe(1);
  expect(deps.mailer.sent.map((email) => email.to)).toEqual(["ada@acme.test"]);
  expect(deps.mailer.sent[0]?.text).toContain("Pricing");
  expect(JSON.stringify(deps.mailer.sent)).not.toContain(canary);
  expect(JSON.stringify(deps.mailer.sent)).not.toContain("Deals");
});

// fails if: a sequence of grants, revokes and departures leaves an active agent with a Collection a member cannot read
it("after each grant, revoke and departure, every active member reads what every active agent keeps", async () => {
  const deps = newDeps();
  const { owner, member, other, sales, pricing, agentId, deals } = await suspendedInDeals(deps);
  const steps: Array<() => Promise<unknown>> = [
    () => grant(deps, owner, pricing, member),
    () => grant(deps, owner, pricing, other),
    () => revokeAccess(deps, owner, { collectionId: pricing, userId: member.userId }),
    () => knowing(deps, owner, agentId, [sales]),
    () => grant(deps, owner, sales, member),
    () => knowing(deps, owner, agentId, [sales, pricing]),
    () => grant(deps, owner, pricing, member),
    () => grant(deps, owner, sales, other),
    () => leaves(deps, other, deals),
  ];
  for (const step of steps) {
    await step();
    await expectEveryoneReads(deps, owner, deals);
  }
});

/** Whether a row can be taken right now: with `nowait`, a row someone holds answers with an error at once. */
async function isFree(
  table: "collection" | "room" | "collection_grant",
  id: string,
  mode: "update" | "share" = "update",
) {
  const client = await testWorker().db.$client.connect();
  try {
    await client.query("begin");
    await client.query(`select id from ${table} where id = $1 for ${mode} nowait`, [id]);
    return true;
  } catch {
    return false;
  } finally {
    await client.query("rollback");
    client.release();
  }
}

/** Holds a row for update on a connection of its own while `race` runs, and lets it go whatever happens. */
async function holdingCollection<T>(collectionId: string, race: () => Promise<T>) {
  const holder = await testWorker().db.$client.connect();
  try {
    await holder.query("begin");
    await holder.query("select id from collection where id = $1 for update", [collectionId]);
    return await race();
  } finally {
    await holder.query("rollback");
    holder.release();
  }
}

// fails if: the mixed-mode pass takes the recipient's grants for share, allowing concurrent changes to upgrade them
it("a grant reserves its recipient's grants for update before reading a third party's newer grant", async () => {
  const deps = newDeps();
  const { owner, member, other, sales, pricing, deals, agentId } = await suspendedInDeals(deps);
  await grant(deps, owner, sales, member);
  await grant(deps, owner, pricing, other);
  const { rows } = await testWorker().db.$client.query<{ id: string }>(
    "select id from collection_grant where workspace_id = $1 and status = 'active' order by id",
    [owner.workspaceId],
  );
  const own = rows[0]?.id;
  const thirdParty = rows[1]?.id;
  if (!own || !thirdParty) throw new Error("missing grants");
  const holder = await testWorker().db.$client.connect();
  let granting: { pending: ReturnType<typeof grantAccess> };
  let ownReadable: boolean;
  try {
    await holder.query("begin");
    await holder.query("select id from collection_grant where id = $1 for update", [thirdParty]);
    granting = await startAndWait(1, () => grant(deps, owner, pricing, member));
    ownReadable = await isFree("collection_grant", own, "share");
  } finally {
    await holder.query("rollback");
    holder.release();
  }
  expect((await granting.pending).ok).toBe(true);
  expect(ownReadable).toBe(false);
  expect(await findRoomAgentStatus(deps.db, owner, deals, agentId)).toBe("active");
});

// fails if: a grant of a Collection no waiting agent knows waits for that agent's Room
it("a grant of what no suspended agent knows does not hold the Room", async () => {
  const deps = newDeps();
  const { owner, member, sales, deals } = await suspendedInDeals(deps);

  const granted = await holdingRoom(deals, () => grant(deps, owner, sales, member));

  expect(granted.ok).toBe(true);
});

// fails if: a return locks its recipient's grants before the other members' older grants, allowing a deadlock
it("a return waits for another member's older grant before taking its recipient's newer grant", async () => {
  const deps = newDeps();
  const { owner, member, other, sales, pricing, deals, agentId } = await suspendedInDeals(deps);
  await grant(deps, owner, pricing, other);
  await grant(deps, owner, sales, member);
  const { rows } = await testWorker().db.$client.query<{ id: string }>(
    "select id from collection_grant where workspace_id = $1 and status = 'active' order by id",
    [owner.workspaceId],
  );
  const older = rows[0]?.id;
  const newer = rows[1]?.id;
  if (!older || !newer) throw new Error("missing grants");
  const holder = await testWorker().db.$client.connect();
  let granting: { pending: ReturnType<typeof grantAccess> };
  let newerFree: boolean;
  try {
    await holder.query("begin");
    await holder.query("select id from collection_grant where id = $1 for update", [older]);
    granting = await startAndWait(1, () => grant(deps, owner, pricing, member));
    newerFree = await isFree("collection_grant", newer);
  } finally {
    await holder.query("rollback");
    holder.release();
  }
  expect((await granting.pending).ok).toBe(true);
  expect(newerFree).toBe(true);
  expect(await findRoomAgentStatus(deps.db, owner, deals, agentId)).toBe("active");
});

// fails if: a revoke holds the Rooms where an agent waits, which it cannot complete
it("a revoke does not hold a Room where an agent waits for that Collection", async () => {
  const deps = newDeps();
  const { owner, member, pricing, deals } = await suspendedInDeals(deps);
  await grant(deps, owner, pricing, member);

  const revoked = await holdingRoom(deals, () =>
    revokeAccess(deps, owner, { collectionId: pricing, userId: member.userId }),
  );

  expect(revoked.ok).toBe(true);
});

// fails if: a revoke needlessly takes the knowledge of agents suspended in a Room it locks for another Collection
it("a revoke in a Room with a waiting agent does not lock that agent's knowledge", async () => {
  const deps = newDeps();
  const { owner, member, other, sales, pricing, deals } = await suspendedInDeals(deps);
  await grant(deps, owner, sales, member);
  await grant(deps, owner, sales, other);
  const scout = await createAgent(deps, owner, { ...ATLAS, name: "Scout", collectionIds: [sales] });
  if (!scout.ok) throw new Error(scout.error.code);
  expect((await addRoomAgent(deps, owner, { roomId: deals, eventId: randomUUID(), agentId: scout.value.id })).ok).toBe(
    true,
  );

  const result = await holdingCollection(pricing, async () => {
    let finished = false;
    const revoking = await startAndWait(1, () =>
      revokeAccess(deps, owner, { collectionId: sales, userId: member.userId }).finally(() => {
        finished = true;
      }),
    );
    return { revoking, finished };
  });
  expect((await result.revoking.pending).ok).toBe(true);
  expect(result.finished).toBe(true);
});

// fails if: a refusal to change the Collection is ignored before changing grants and returning agents
it("a member who reads the Collection still cannot grant it and return its agent", async () => {
  const deps = newDeps();
  const { owner, member, other, pricing, agentId, deals } = await suspendedInDeals(deps);
  await grant(deps, owner, pricing, member);
  expect(await grantAccess(deps, member, { collectionId: pricing, userId: other.userId })).toEqual({
    ok: false,
    error: { code: "forbidden" },
  });
  expect(await findRoomAgentStatus(deps.db, owner, deals, agentId)).toBe("suspended");
});

// fails if: the Collections go out of id order, or one of them is not held: a revoke of it could pass the return by
it("a grant takes the other Collections an agent knows by id, the one granted among them", async () => {
  const deps = newDeps();
  const { owner, member, sales, pricing, agentId } = await suspendedInDeals(deps);
  expect((await knowing(deps, owner, agentId, [sales, pricing])).ok).toBe(true);
  // Made in this order, so of ids in this order.
  expect(sales < pricing).toBe(true);

  // The smaller is held: a grant of the larger waits for it before taking its own.
  const asLarger = await holdingCollection(sales, async () => {
    const granting = await startAndWait(1, () => grant(deps, owner, pricing, member));
    return { granting, ownFree: await isFree("collection", pricing) };
  });
  expect(asLarger.ownFree).toBe(true);
  expect((await asLarger.granting.pending).ok).toBe(true);

  // The larger is held: a grant of the smaller has its own already, and waits for the other.
  const asSmaller = await holdingCollection(pricing, async () => {
    const granting = await startAndWait(1, () => grant(deps, owner, sales, member));
    return { granting, ownFree: await isFree("collection", sales, "share") };
  });
  expect(asSmaller.ownFree).toBe(false);
  expect((await asSmaller.granting.pending).ok).toBe(true);
});

// fails if: a grant takes its recipient's grants before the larger Collections its return needs, inverting lock order
it("a return holds every known Collection before waiting for the recipient's grants", async () => {
  const deps = newDeps();
  const { owner, member, other, sales, pricing, agentId } = await suspendedInDeals(deps);
  expect((await knowing(deps, owner, agentId, [sales, pricing])).ok).toBe(true);
  await grant(deps, owner, pricing, member);
  await grant(deps, owner, sales, other);
  await grant(deps, owner, pricing, other);
  const holder = await testWorker().db.$client.connect();
  let granting: { pending: ReturnType<typeof grantAccess> };
  let largerFree: boolean;
  let largerReadable: boolean;
  try {
    await holder.query("begin");
    await holder.query(
      "select id from collection_grant where collection_id = $1 and user_id = $2 and status = 'active' for update",
      [pricing, member.userId],
    );
    granting = await startAndWait(1, () => grant(deps, owner, sales, member));
    largerFree = await isFree("collection", pricing);
    largerReadable = await isFree("collection", pricing, "share");
  } finally {
    await holder.query("rollback");
    holder.release();
  }
  expect((await granting.pending).ok).toBe(true);
  expect(largerFree).toBe(false);
  expect(largerReadable).toBe(true);
});

// fails if: the Rooms a grant holds go in two runs (those requiring the Collection, then those where an agent waits),
// out of id order: another change taking them by id would wait for this one while it waits for that one
it("a grant takes the Rooms it may change by id, whichever reason each is in", async () => {
  const deps = newDeps();
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  const member = (await personIn(deps, owner.workspaceId, cal, "member")).auth;
  const shared = await collectionOf(deps, owner, "Shared");
  await grant(deps, owner, shared, member);
  const atlas = await createAgent(deps, owner, { ...ATLAS, collectionIds: [] });
  const scout = await createAgent(deps, owner, { ...ATLAS, name: "Scout", collectionIds: [shared] });
  if (!atlas.ok || !scout.ok) throw new Error("no agent");
  // Waiting is the older Room, of the smaller id; Requiring asks for the Collection through Scout.
  const waiting = await roomOf(deps, owner, "Waiting", [member]);
  const requiring = await roomOf(deps, owner, "Requiring", [member]);
  for (const [roomId, agentId] of [
    [waiting, atlas.value.id],
    [requiring, scout.value.id],
  ] as const) {
    expect((await addRoomAgent(deps, owner, { roomId, eventId: randomUUID(), agentId })).ok).toBe(true);
  }
  // Cal loses the Collection: suspended in Requiring; and Atlas, now knowing it, is suspended in Waiting.
  await revokeAccess(deps, owner, { collectionId: shared, userId: member.userId });
  expect((await knowing(deps, owner, atlas.value.id, [shared])).ok).toBe(true);
  expect(await findRoomAgentStatus(deps.db, owner, waiting, atlas.value.id)).toBe("suspended");
  expect(waiting < requiring).toBe(true);

  const { granting, waitingFree } = await holdingRoom(requiring, async () => {
    const granting = await startAndWait(1, () => grant(deps, owner, shared, member));
    return { granting, waitingFree: await isFree("room", waiting) };
  });

  expect(waitingFree).toBe(false);
  expect((await granting.pending).ok).toBe(true);
  expect(await findRoomAgentStatus(deps.db, owner, waiting, atlas.value.id)).toBe("active");
});

// fails if: an agent coming back brings what another suspended agent of the Room knows
it("two agents back in a Room bring each what it knows", async () => {
  const deps = newDeps();
  const { owner, member, other, sales, pricing, agentId, deals } = await suspendedInDeals(deps);
  const scout = await createAgent(deps, owner, { ...ATLAS, name: "Scout", collectionIds: [] });
  if (!scout.ok) throw new Error(scout.error.code);
  expect((await addRoomAgent(deps, owner, { roomId: deals, eventId: randomUUID(), agentId: scout.value.id })).ok).toBe(
    true,
  );
  expect((await editAgent(deps, owner, scout.value.id, { ...ATLAS, name: "Scout", collectionIds: [sales] })).ok).toBe(
    true,
  );
  await grant(deps, owner, sales, member);
  await grant(deps, owner, sales, other);
  await grant(deps, owner, pricing, member);

  await grant(deps, owner, pricing, other);

  expect(await listAgentRoomCollectionIds(deps.db, owner, deals, agentId)).toEqual([pricing]);
  expect(await listAgentRoomCollectionIds(deps.db, owner, deals, scout.value.id)).toEqual([sales]);
});

// fails if: a Room with the Collection already, by another agent, counts as new for the return: a second version
it("a return with a Collection the Room already has takes no new version of its permissions", async () => {
  const deps = newDeps();
  const { owner, member, other, sales, pricing, agentId, deals } = await suspendedInDeals(deps);
  await grant(deps, owner, sales, member);
  await grant(deps, owner, sales, other);
  const scout = await createAgent(deps, owner, { ...ATLAS, name: "Scout", collectionIds: [sales] });
  if (!scout.ok) throw new Error(scout.error.code);
  expect((await addRoomAgent(deps, owner, { roomId: deals, eventId: randomUUID(), agentId: scout.value.id })).ok).toBe(
    true,
  );
  expect((await knowing(deps, owner, agentId, [sales, pricing])).ok).toBe(true);
  await grant(deps, owner, pricing, member);
  const seq = await lastSeq(deps, owner, deals);

  await grant(deps, owner, pricing, other);

  const page = await listRoomEvents({ ...deps, readableCollections }, owner, { roomId: deals, after: seq, limit: 50 });
  if (!page.ok) throw new Error(page.error.code);
  const added = page.value.events.flatMap((event) =>
    event.type === "collection.added" ? [[event.payload.name, event.payload.permissionsVersion !== undefined]] : [],
  );
  expect(added.sort()).toEqual([
    ["Pricing", true],
    ["Sales playbook", false],
  ]);
});

// fails if: a person who left the workspace is still read as a member, or a Room is left out of the return
it("leaving the workspace brings the agent back in every Room it completes", async () => {
  const deps = newDeps();
  const { owner, member, other, pricing, agentId, deals } = await suspendedInDeals(deps);
  await grant(deps, owner, pricing, member);
  const second = await roomOf(deps, owner, "Second", [other]);
  expect((await knowing(deps, owner, agentId, [])).ok).toBe(true);
  expect((await addRoomAgent(deps, owner, { roomId: second, eventId: randomUUID(), agentId })).ok).toBe(true);
  expect((await knowing(deps, owner, agentId, [pricing])).ok).toBe(true);
  const published: string[] = [];
  const spying = {
    ...deps,
    redis: {
      ...deps.redis,
      async publish(channel: string, message: string) {
        published.push(message);
        await deps.redis.publish(channel, message);
      },
    },
  };

  await removeFromWorkspace(spying, owner, { userId: other.userId }, agentReturns);

  for (const roomId of [deals, second]) {
    expect(await findRoomAgentStatus(deps.db, owner, roomId, agentId)).toBe("active");
    const seq = await lastSeq(deps, owner, roomId);
    expect(published.some((message) => message.includes(roomId) && message.includes(`"seq":${seq}`))).toBe(true);
  }
});
