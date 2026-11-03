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
import { archiveAgent, createAgent, editAgent } from "../agents/index.ts";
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

// fails if: the edit takes the agent's row in a Room before that Room's lock: removing the agent, which holds the Room
// and then writes the row, would close a cycle with it (deadlock)
it("an edit waiting for a Room leaves the agent's row there to who holds the Room, and skips the Room it left", async () => {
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

// fails if: the return takes the grants in more than one call, or out of id order: it would hold one while a change of
// another of the same person's waited for it, and that change waits for the one it holds
it("a grant takes every grant it reads for a return in one call, by id", async () => {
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
  const { owner, member, other, pricing, deals } = await suspendedInDeals(deps);
  await grant(deps, owner, pricing, member);

  await grant(deps, owner, pricing, other);

  const lines = deps.logger.lines.filter((line) => line.msg === "room agent access changed");
  expect(lines.at(-1)?.result).toBe("agent_reinstated");
  expect(lines.at(-1)?.roomId).toBe(toPublicId("room", deals));
  expect(JSON.stringify(deps.logger.lines)).not.toContain("Atlas");
  expect(JSON.stringify(deps.logger.lines)).not.toContain("Pricing");
});

// fails if: a workspace's grant reaches an agent of another, or a person of another workspace gets anything
it("a grant brings back only the agents of its own workspace", async () => {
  const deps = newDeps();
  const { owner, member, other, pricing, agentId, deals } = await suspendedInDeals(deps);
  const { auth: stranger } = await ownerOfNewWorkspace(deps, bob);
  await grant(deps, owner, pricing, member);

  expect((await grantAccess(deps, stranger, { collectionId: pricing, userId: other.userId })).ok).toBe(false);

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
