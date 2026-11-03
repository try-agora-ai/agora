import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Clock } from "../../platform/clock.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeToolServer } from "../../testing/fakes/tool-server.ts";
import { holdingRoom, lockWaiters, startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { ATLAS } from "../../testing/runs.ts";
import { testWorker } from "../../testing/worker.ts";
import { createAgent, editAgent } from "../agents/index.ts";
import { findActiveRoles } from "../identity/index.ts";
import { missingCollections } from "../policy/index.ts";
import {
  addRoomAgent,
  addRoomMember,
  createRoom,
  findRoomAgentStatus,
  followRoom,
  listActiveMemberIds,
  listAgentRooms,
  listRoomAgentIds,
  listRoomEvents,
  postMessage,
  removeRoomAgent,
} from "../rooms/index.ts";
import { beginGeneration, changeRunState, postRunReply, queueRuns } from "../runs/index.ts";
import { createCollection } from "./create-collection.ts";
import { createTool } from "./create-tool.ts";
import { entryAccess, findRequiredCollectionIds } from "./entry-requirement.ts";
import { grantAccess } from "./grant-access.ts";
import { findGrantedCollectionIds } from "./grants.repo.ts";
import { readableCollections } from "./readable-collections.ts";
import { listAgentRoomCollectionIds, listRoomCollectionRecords } from "./room-collections.repo.ts";
import { listRoomTools } from "./room-tools.ts";

// #757 (ADR-0082): a change of an agent's knowledge is never refused because of a Room: each of its Rooms follows it,
// or suspends the agent where a member does not read what it would bring, until an edit brings it back.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };
const cal = { subject: "google-cal", email: "cal@acme.test", name: "Cal" };

/** Deps whose clock moves a second at each reading, so what is made later has a later id. */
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

/**
 * Ada's workspace with Sales playbook and Pricing; Cal, a member granted Sales playbook only; Atlas, knowing Sales
 * playbook, in Launch (Ada alone), Deals (with Cal) and Board (Ada alone).
 */
async function acme(deps: TestDeps) {
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  const member = (await personIn(deps, owner.workspaceId, cal, "member")).auth;
  const sales = await collectionOf(deps, owner, "Sales playbook");
  const pricing = await collectionOf(deps, owner, "Pricing");
  await grantAccess(deps, owner, { collectionId: sales, userId: member.userId });
  const atlas = await createAgent(deps, owner, { ...ATLAS, collectionIds: [sales] });
  if (!atlas.ok) throw new Error(atlas.error.code);
  const rooms = {
    launch: await roomOf(deps, owner, "Launch"),
    deals: await roomOf(deps, owner, "Deals", [member]),
    board: await roomOf(deps, owner, "Board"),
  };
  for (const roomId of Object.values(rooms)) {
    const added = await addRoomAgent(deps, owner, { roomId, eventId: randomUUID(), agentId: atlas.value.id });
    if (!added.ok) throw new Error(added.error.code);
  }
  return { owner, member, sales, pricing, agentId: atlas.value.id, rooms };
}

async function lastSeq(deps: TestDeps, viewer: AuthContext, roomId: string) {
  const page = await listRoomEvents(deps, viewer, { roomId, limit: 1 });
  if (!page.ok) throw new Error(page.error.code);
  return page.value.events.at(-1)?.seq ?? 0;
}

/** The Room's events after `after`, by type and what they name. */
async function eventsAfter(deps: TestDeps, viewer: AuthContext, roomId: string, after: number) {
  const page = await listRoomEvents({ ...deps, readableCollections }, viewer, { roomId, after, limit: 50 });
  if (!page.ok) throw new Error(page.error.code);
  return page.value.events.map((event) => {
    if (event.type === "collection.added" || event.type === "collection.removed") {
      return [event.type, event.payload.name];
    }
    if (event.type === "agent.suspended") {
      return [event.type, event.payload.collections.map((collection) => collection.name), event.payload.userIds];
    }
    if (event.type === "agent.reinstated") return [event.type, event.payload.name, event.payload.agentId];
    return [event.type];
  });
}

const knowing = (deps: TestDeps, owner: AuthContext, agentId: string, collectionIds: string[], instructions?: string) =>
  editAgent(deps, owner, agentId, { ...ATLAS, ...(instructions && { instructions }), collectionIds });

const collectionsIn = async (deps: TestDeps, owner: AuthContext, roomId: string) =>
  (await listRoomCollectionRecords(deps.db, owner, roomId)).map((record) => record.collectionId);

// fails if: an edit with a new Collection is refused because of a Room, is not applied where every member reads it, or
// does not suspend the agent where a member does not, taking its Collections out there
it("an edit with a new Collection follows in the Rooms where everyone reads it, and suspends the agent where one does not", async () => {
  const deps = newDeps();
  const { owner, member, sales, pricing, agentId, rooms } = await acme(deps);
  const seqs = {
    launch: await lastSeq(deps, owner, rooms.launch),
    deals: await lastSeq(deps, owner, rooms.deals),
  };

  const edited = await knowing(deps, owner, agentId, [pricing]);

  expect(edited.ok).toBe(true);
  expect(await eventsAfter(deps, owner, rooms.launch, seqs.launch)).toEqual([
    ["collection.removed", "Sales playbook"],
    ["collection.added", "Pricing"],
  ]);
  expect(await eventsAfter(deps, owner, rooms.deals, seqs.deals)).toEqual([
    ["agent.suspended", ["Pricing"], [member.userId]],
    ["collection.removed", "Sales playbook"],
  ]);
  expect(await collectionsIn(deps, owner, rooms.launch)).toEqual([pricing]);
  expect(await collectionsIn(deps, owner, rooms.board)).toEqual([pricing]);
  expect(await collectionsIn(deps, owner, rooms.deals)).toEqual([]);
  expect(await findRoomAgentStatus(deps.db, owner, rooms.deals, agentId)).toBe("suspended");
  expect(await listRoomAgentIds(deps.db, owner, rooms.deals)).toEqual([]);
  // Its Collections out of Deals, nothing of the agent's counts in its entry requirement.
  expect(await findRequiredCollectionIds(deps.db, owner, rooms.deals)).toEqual([]);
  expect(sales).not.toBe(pricing);
  // ADR-0014: no name of a Collection in the logs.
  expect(JSON.stringify(deps.logger.lines)).not.toContain("Pricing");
});

// fails if: a suspended agent stays suspended after an edit every member reads, or comes back without its Collections
it("the next edit every member reads brings the suspended agent back, with its Collections", async () => {
  const deps = newDeps();
  const { owner, sales, pricing, agentId, rooms } = await acme(deps);
  expect((await knowing(deps, owner, agentId, [pricing])).ok).toBe(true);
  const seq = await lastSeq(deps, owner, rooms.deals);

  const back = await knowing(deps, owner, agentId, [sales]);

  expect(back.ok).toBe(true);
  expect(await eventsAfter(deps, owner, rooms.deals, seq)).toEqual([
    ["agent.reinstated", "Atlas", agentId],
    ["collection.added", "Sales playbook"],
  ]);
  expect(await findRoomAgentStatus(deps.db, owner, rooms.deals, agentId)).toBe("active");
  expect(await collectionsIn(deps, owner, rooms.deals)).toEqual([sales]);
});

// fails if: an edit that changes nothing of what the Rooms see writes in them, or one that keeps a suspended agent
// suspended writes again
it("an edit that changes nothing of the knowledge writes nothing in the Rooms", async () => {
  const deps = newDeps();
  const { owner, pricing, agentId, rooms } = await acme(deps);
  expect((await knowing(deps, owner, agentId, [pricing])).ok).toBe(true);
  const seqs = await Promise.all(Object.values(rooms).map((roomId) => lastSeq(deps, owner, roomId)));

  const edited = await knowing(deps, owner, agentId, [pricing], "Answer in French.");

  expect(edited.ok && edited.value.version).toBe(3);
  expect(await Promise.all(Object.values(rooms).map((roomId) => lastSeq(deps, owner, roomId)))).toEqual(seqs);
});

// fails if: a suspended agent can be mentioned, or its run in progress posts its reply
it("a suspended agent cannot be mentioned, and its run in progress does not post", async () => {
  const deps = newDeps();
  const { owner, pricing, agentId, rooms } = await acme(deps);
  const asked = await postMessage(deps, owner, { roomId: rooms.deals, eventId: randomUUID(), text: "Go." });
  if (!asked.ok) throw new Error(asked.error.code);
  const [run] = await queueRuns(deps, owner, {
    roomId: rooms.deals,
    triggerSeq: asked.value.event.seq,
    agentIds: [agentId],
  });
  if (!run) throw new Error("no run was queued");
  const working = await changeRunState(deps, owner, { runId: run.runId, status: "working" });
  if (!working.ok) throw new Error(working.error.code);
  const begun = await beginGeneration(deps, owner, { runId: run.runId });
  if (!begun.ok) throw new Error(begun.error.code);
  expect((await knowing(deps, owner, agentId, [pricing])).ok).toBe(true);

  const mention = { type: "agent" as const, id: agentId };
  const mentioned = await postMessage(deps, owner, {
    roomId: rooms.deals,
    eventId: randomUUID(),
    text: "@Atlas look",
    mentions: [mention],
    mentionSpans: [{ ...mention, start: 0, end: 6 }],
  });
  const posted = await postRunReply(deps, owner, {
    runId: run.runId,
    text: "Done.",
    permissionsVersion: begun.value.permissionsVersion,
  });

  expect(mentioned).toEqual({ ok: false, error: { code: "mention_not_available", mention } });
  // The agent is no longer active in the Room: its run ends there, and nothing enters.
  expect(posted).toEqual({ ok: true, value: { outcome: "agent_not_in_room", resent: false } });
  const page = await listRoomEvents(deps, owner, { roomId: rooms.deals, limit: 50 });
  expect(page.ok && page.value.events.filter((event) => event.author.type === "agent")).toEqual([]);
});

// fails if: an agent's entry into a Room does not wait for an edit of its knowledge in progress, and brings into the
// Room what the edit is taking away (N3 of the review of #754)
it("an agent's entry into a Room waits for an edit of its knowledge in progress, and brings what the edit left", async () => {
  const deps = newDeps();
  const { owner, pricing, agentId } = await acme(deps);
  const fresh = await roomOf(deps, owner, "Fresh");
  // The edit pauses inside its transaction, holding the agent's row, when it reaches the agent's Rooms.
  let reached: () => void = () => undefined;
  let resume: () => void = () => undefined;
  const atRooms = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const resumed = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const paused = {
    ...deps,
    agentRooms: {
      ...deps.agentRooms,
      async holdRooms(...args: Parameters<typeof deps.agentRooms.holdRooms>) {
        reached();
        await resumed;
        return deps.agentRooms.holdRooms(...args);
      },
    },
  };
  const editing = knowing(paused, owner, agentId, [pricing]);
  await atRooms;

  const entering = await startAndWait(1, () =>
    addRoomAgent(deps, owner, { roomId: fresh, eventId: randomUUID(), agentId }),
  );
  const waiting = await lockWaiters();
  resume();

  expect(waiting).toBe(1);
  expect((await editing).ok).toBe(true);
  expect((await entering.pending).ok).toBe(true);
  // The entry read the agent once the edit committed: it brings Pricing, not the Sales playbook the edit took away.
  expect(await collectionsIn(deps, owner, fresh)).toEqual([pricing]);
});

// fails if: an edit in one workspace writes in a Room of another
it("an edit writes only in the Rooms of its own workspace", async () => {
  const deps = newDeps();
  const { owner, pricing, agentId, rooms } = await acme(deps);
  const { auth: other } = await ownerOfNewWorkspace(deps, bob, "Globex");
  const theirs = await roomOf(deps, other, "Theirs");
  const seq = await lastSeq(deps, other, theirs);

  expect((await knowing(deps, owner, agentId, [pricing])).ok).toBe(true);

  expect(await lastSeq(deps, other, theirs)).toBe(seq);
  expect(await collectionsIn(deps, owner, rooms.launch)).toEqual([pricing]);
});

/** Every active member of the Room reads every Collection an active agent of it keeps there (ADR-0082). */
async function everyoneReadsTheAgents(deps: TestDeps, owner: AuthContext, roomId: string) {
  const members = await deps.db.transaction((tx) => listActiveMemberIds(tx, owner, roomId));
  const roles = await findActiveRoles(deps.db, owner, members);
  for (const agentId of await listRoomAgentIds(deps.db, owner, roomId)) {
    const kept = await listAgentRoomCollectionIds(deps.db, owner, roomId, agentId);
    for (const userId of members) {
      const granted = await findGrantedCollectionIds(deps.db, owner, userId);
      const person = { role: roles.get(userId) ?? null, grantedCollectionIds: granted };
      if (missingCollections(person, kept).length > 0) return false;
    }
  }
  return true;
}

// fails if: after some edit, an active agent keeps in a Room a Collection an active member there does not read
it("after each edit of a sequence, every active member reads what every active agent keeps in every Room", async () => {
  const deps = newDeps();
  const { owner, sales, pricing, agentId, rooms } = await acme(deps);
  const sequence = [[pricing], [sales, pricing], [sales], [], [pricing, sales], [sales]];
  const held: boolean[] = [];
  for (const collectionIds of sequence) {
    expect((await knowing(deps, owner, agentId, collectionIds)).ok).toBe(true);
    for (const roomId of Object.values(rooms)) held.push(await everyoneReadsTheAgents(deps, owner, roomId));
  }

  expect(held).toEqual(Array.from({ length: sequence.length * 3 }, () => true));
});

// fails if: a suspended agent's run is offered a Tool in the Room (N2 of the review of #755)
it("a suspended agent's run uses no Tool in the Room, even one for the whole workspace", async () => {
  const toolServer = new FakeToolServer();
  toolServer.serve("https://mcp.linear.test/mcp", "token", [
    { name: "list_issues", description: null, inputSchema: { type: "object" }, readOnlyHint: true },
  ]);
  let now = new Date("2026-11-01T10:00:00.000Z").getTime();
  const deps = makeTestDeps({
    toolServer,
    clock: {
      now: () => {
        now += 1_000;
        return new Date(now);
      },
    },
  });
  const { owner, pricing, agentId, rooms } = await acme(deps);
  const created = await createTool(deps, owner, {
    name: "Linear",
    serverUrl: "https://mcp.linear.test/mcp",
    token: "token",
    accountName: "agora-bot@acme.test",
    audienceCollectionId: null,
  });
  if (!created.ok) throw new Error(created.error.code);
  const toolIds = [created.value.id];
  const before = await deps.db.transaction((tx) => listRoomTools(tx, owner, rooms.deals, agentId, toolIds));
  expect((await knowing(deps, owner, agentId, [pricing])).ok).toBe(true);

  const after = await deps.db.transaction((tx) => listRoomTools(tx, owner, rooms.deals, agentId, toolIds));

  expect([before.map((tool) => tool.name), after]).toEqual([["Linear"], []]);
});

// fails if: an edit announces a Room it did not write in, announces one twice or not at all, or an identical save
// announces or logs a change
it("an edit announces each Room it wrote in once, with the Room's last seq; an identical save announces nothing", async () => {
  const deps = newDeps();
  const { owner, member, pricing, agentId, rooms } = await acme(deps);
  const roadmap = await collectionOf(deps, owner, "Roadmap");
  const heard: unknown[] = [];
  const probed = {
    ...deps,
    redis: {
      ...deps.redis,
      async publish(channel: string, message: string) {
        heard.push(JSON.parse(message));
        await deps.redis.publish(channel, message);
      },
    },
  };
  const edited = () => deps.logger.lines.filter((line) => line.msg === "agent edited").length;
  expect((await knowing(probed, owner, agentId, [pricing])).ok).toBe(true);
  const first = heard.splice(0);
  const logged = edited();

  // Cal reads Roadmap: Deals still lacks only Pricing for Cal, keeps the agent suspended as it was and writes nothing.
  await grantAccess(deps, owner, { collectionId: roadmap, userId: member.userId });
  expect((await knowing(probed, owner, agentId, [pricing, roadmap])).ok).toBe(true);
  const second = heard.splice(0);
  expect((await knowing(probed, owner, agentId, [pricing, roadmap])).ok).toBe(true);

  expect(first).toEqual(
    [
      { roomId: rooms.launch, seq: (await lastSeq(deps, owner, rooms.launch)) - 1 },
      { roomId: rooms.deals, seq: await lastSeq(deps, owner, rooms.deals) },
      { roomId: rooms.board, seq: (await lastSeq(deps, owner, rooms.board)) - 1 },
    ].sort((a, b) => (a.roomId < b.roomId ? -1 : 1)),
  );
  expect(second).toEqual(
    [
      { roomId: rooms.launch, seq: await lastSeq(deps, owner, rooms.launch) },
      { roomId: rooms.board, seq: await lastSeq(deps, owner, rooms.board) },
    ].sort((a, b) => (a.roomId < b.roomId ? -1 : 1)),
  );
  expect(heard).toEqual([]);
  expect([logged, edited()]).toEqual([1, 2]);
  // Each logged with its version, by public id; the identical save logs nothing.
  expect(
    deps.logger.lines.filter((line) => line.msg === "agent edited").map((line) => [line.agentId, line.version]),
  ).toEqual([
    [`agent_${agentId}`, 2],
    [`agent_${agentId}`, 3],
  ]);
});

// fails if: a suspension blames a member for a Collection they read, or names a Collection the Room already has
it("a suspension names only who lacks a new Collection, and only the Collections they lack", async () => {
  const deps = newDeps();
  const { owner, member, sales, pricing, agentId } = await acme(deps);
  const dan = (
    await personIn(deps, owner.workspaceId, { subject: "google-dan", email: "dan@acme.test", name: "Dan" }, "member")
  ).auth;
  for (const collectionId of [sales, pricing]) await grantAccess(deps, owner, { collectionId, userId: dan.userId });
  const roomId = await roomOf(deps, owner, "Pipeline", [member, dan]);
  expect((await addRoomAgent(deps, owner, { roomId, eventId: randomUUID(), agentId })).ok).toBe(true);
  const seq = await lastSeq(deps, owner, roomId);

  expect((await knowing(deps, owner, agentId, [sales, pricing])).ok).toBe(true);

  expect(await eventsAfter(deps, owner, roomId, seq)).toEqual([
    ["agent.suspended", ["Pricing"], [member.userId]],
    ["collection.removed", "Sales playbook"],
  ]);
});

// fails if: a Collection another agent already brought to the Room raises its permissions' version again
it("a Collection another agent already keeps in the Room comes with the agent's row, without a new version", async () => {
  const deps = newDeps();
  const { owner, sales, pricing, agentId, rooms } = await acme(deps);
  const scout = await createAgent(deps, owner, { ...ATLAS, name: "Scout", collectionIds: [pricing] });
  if (!scout.ok) throw new Error(scout.error.code);
  expect(
    (await addRoomAgent(deps, owner, { roomId: rooms.launch, eventId: randomUUID(), agentId: scout.value.id })).ok,
  ).toBe(true);
  const seq = await lastSeq(deps, owner, rooms.launch);

  expect((await knowing(deps, owner, agentId, [sales, pricing])).ok).toBe(true);

  const page = await listRoomEvents(deps, owner, { roomId: rooms.launch, after: seq, limit: 10 });
  if (!page.ok) throw new Error(page.error.code);
  expect(page.value.events.map((event) => [event.type, event.payload])).toEqual([
    ["collection.added", { collectionId: pricing, name: "Pricing", agentId }],
  ]);
});

// fails if: a suspended agent can be added to its Room again once everyone reads what it knows, or cannot be taken
// out of it
it("a suspended agent is already in its Room, and can be taken out of it", async () => {
  const deps = newDeps();
  const { owner, member, pricing, agentId, rooms } = await acme(deps);
  expect((await knowing(deps, owner, agentId, [pricing])).ok).toBe(true);
  // Cal reads Pricing now; the return by a grant is #757's next slice, so the agent stays suspended until then.
  await grantAccess(deps, owner, { collectionId: pricing, userId: member.userId });

  const again = await addRoomAgent(deps, owner, { roomId: rooms.deals, eventId: randomUUID(), agentId });
  const out = await removeRoomAgent(deps, owner, { roomId: rooms.deals, eventId: randomUUID(), agentId });

  expect(again.ok || again.error.code).toBe("agent_already_in_room");
  expect(out.ok).toBe(true);
  // Out of the Room: neither active nor suspended there.
  expect(await findRoomAgentStatus(deps.db, owner, rooms.deals, agentId)).toBeUndefined();
});

// fails if: an agent's suspension names to a member a Collection they do not read, or does not count it (N1 of the
// review: the rule of #754's refusal)
it("each person reads an agent's suspension naming only the Collections they read, and counting the others", async () => {
  const deps = newDeps();
  const { owner, member, pricing, agentId, rooms } = await acme(deps);
  const seq = await lastSeq(deps, owner, rooms.deals);
  expect((await knowing(deps, owner, agentId, [pricing])).ok).toBe(true);

  const readBy = async (viewer: AuthContext, reader?: typeof readableCollections) => {
    const page = await listRoomEvents({ ...deps, ...(reader && { readableCollections: reader }) }, viewer, {
      roomId: rooms.deals,
      after: seq,
      limit: 10,
    });
    if (!page.ok) throw new Error(page.error.code);
    return page.value.events.flatMap((event) =>
      event.type === "agent.suspended"
        ? [[event.payload.collections.map((collection) => collection.name), event.payload.hiddenCollectionCount]]
        : [],
    );
  };

  expect(await readBy(owner, readableCollections)).toEqual([[["Pricing"], 0]]);
  expect(await readBy(member, readableCollections)).toEqual([[[], 1]]);
  // Without the Library's reader, nobody is told a name.
  expect(await readBy(owner)).toEqual([[[], 1]]);
});

// fails if: the suspension or the return of an agent in a Room is not logged with its result, or is logged with a
// name (ADR-0082, observability; ADR-0014)
it("the suspension and the return of an agent in a Room are logged by result, with ids and a count", async () => {
  const deps = newDeps();
  const { owner, sales, pricing, agentId, rooms } = await acme(deps);

  expect((await knowing(deps, owner, agentId, [pricing])).ok).toBe(true);
  expect((await knowing(deps, owner, agentId, [sales])).ok).toBe(true);

  const lines = deps.logger.lines.filter((line) => line.msg === "room agent access changed");
  expect(
    lines.map(({ roomId, agentId: agent, actorId, result, missingCount }) => [
      roomId,
      agent,
      actorId,
      result,
      missingCount,
    ]),
  ).toEqual([
    [`room_${rooms.deals}`, `agent_${agentId}`, `user_${owner.userId}`, "agent_suspended", 1],
    [`room_${rooms.deals}`, `agent_${agentId}`, `user_${owner.userId}`, "agent_reinstated", undefined],
  ]);
  expect(lines.map((line) => line.seq)).toEqual([
    (await lastSeq(deps, owner, rooms.deals)) - 2,
    await lastSeq(deps, owner, rooms.deals),
  ]);
  expect(JSON.stringify(lines)).not.toMatch(/Pricing|Sales|Atlas/);
});

// fails if: an agent still suspended, now for another Collection, keeps the old suspension as the last word (N3)
it("an agent still suspended for something else is suspended again, saying what it lacks now", async () => {
  const deps = newDeps();
  const { owner, member, pricing, agentId, rooms } = await acme(deps);
  const roadmap = await collectionOf(deps, owner, "Roadmap");
  expect((await knowing(deps, owner, agentId, [pricing])).ok).toBe(true);
  const seq = await lastSeq(deps, owner, rooms.deals);

  expect((await knowing(deps, owner, agentId, [roadmap])).ok).toBe(true);
  const roadmapSeq = await lastSeq(deps, owner, rooms.deals);
  // Cal now reads Roadmap, and Pricing comes back with it: what is lacking is Pricing again.
  await grantAccess(deps, owner, { collectionId: roadmap, userId: member.userId });
  expect((await knowing(deps, owner, agentId, [roadmap, pricing])).ok).toBe(true);

  expect(await eventsAfter(deps, owner, rooms.deals, seq)).toEqual([
    ["agent.suspended", ["Roadmap"], [member.userId]],
    ["agent.suspended", ["Pricing"], [member.userId]],
  ]);
  expect(roadmapSeq).toBe(seq + 1);
  expect(await findRoomAgentStatus(deps.db, owner, rooms.deals, agentId)).toBe("suspended");
});

// fails if: the Rooms of an agent leave out those where it is suspended, or do not mark them (N4)
it("the Rooms of an agent include those where it is suspended, marked", async () => {
  const deps = newDeps();
  const { owner, member, pricing, agentId, rooms } = await acme(deps);
  expect((await knowing(deps, owner, agentId, [pricing])).ok).toBe(true);

  const listed = await listAgentRooms(deps, owner, agentId);
  const byCal = await listAgentRooms(deps, member, agentId);

  expect(listed.ok && listed.value.rooms.map((room) => [room.id, room.suspended])).toEqual([
    [rooms.board, false],
    [rooms.deals, true],
    [rooms.launch, false],
  ]);
  // Cal, in Deals alone, is told the other two by count.
  expect(byCal.ok && [byCal.value.rooms.map((room) => [room.id, room.suspended]), byCal.value.otherRooms]).toEqual([
    [[rooms.deals, true]],
    2,
  ]);
});

// fails if: an edit takes a member's grants Room by Room, out of id order, and deadlocks with a change of another of
// their grants, which takes them all in order (B1 of the review, ADR-0054)
it("an edit holding a member's grants waits for a change of another of their grants, in id order, with no deadlock", async () => {
  const deps = newDeps();
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  const member = (await personIn(deps, owner.workspaceId, cal, "member")).auth;
  const early = await collectionOf(deps, owner, "Early");
  const late = await collectionOf(deps, owner, "Late");
  // Cal's grant to Early is older, so of a smaller id, than the one to Late.
  await grantAccess(deps, owner, { collectionId: early, userId: member.userId });
  await grantAccess(deps, owner, { collectionId: late, userId: member.userId });
  const scout = await createAgent(deps, owner, { ...ATLAS, name: "Scout", collectionIds: [early] });
  const atlas = await createAgent(deps, owner, { ...ATLAS, collectionIds: [] });
  if (!scout.ok || !atlas.ok) throw new Error("no agent");
  // The first Room already has Early, by Scout: there the edit adds only Late; in the second, both.
  const first = await roomOf(deps, owner, "First", [member]);
  const second = await roomOf(deps, owner, "Second", [member]);
  for (const [roomId, agentId] of [
    [first, scout.value.id],
    [first, atlas.value.id],
    [second, atlas.value.id],
  ] as const) {
    expect((await addRoomAgent(deps, owner, { roomId, eventId: randomUUID(), agentId })).ok).toBe(true);
  }
  const grantOf = async (collectionId: string) => {
    const { rows } = await testWorker().db.$client.query<{ id: string }>(
      "select id from collection_grant where collection_id = $1 and user_id = $2",
      [collectionId, member.userId],
    );
    return rows[0]?.id;
  };
  const [smaller, larger] = [await grantOf(early), await grantOf(late)];
  // A change of another grant of Cal's, as a revoke takes them: all of them, by id; here, the smaller one taken.
  const changing = await testWorker().db.$client.connect();
  let editing: { pending: ReturnType<typeof editAgent> } | undefined;
  let largerTaken: unknown;
  try {
    await changing.query("begin");
    await changing.query("set local lock_timeout = '3s'");
    await changing.query("select id from collection_grant where id = $1 for update", [smaller]);
    editing = await startAndWait(1, () => knowing(deps, owner, atlas.value.id, [early, late]));
    // The edit waits for the smaller grant holding no other: the change takes the larger one too.
    largerTaken = await changing.query("select id from collection_grant where id = $1 for update", [larger]).then(
      () => "taken",
      (error: Error) => error.message,
    );
  } finally {
    await changing.query("rollback");
    changing.release();
  }

  expect(largerTaken).toBe("taken");
  expect((await editing?.pending)?.ok).toBe(true);
  expect((smaller ?? "") < (larger ?? "")).toBe(true);
  expect(await collectionsIn(deps, owner, second)).toEqual([early, late].sort());
});

// fails if: an agent suspended, back and then lacking the same again is not suspended again, because its last
// suspension said the same (N3)
it("an agent back in its Room is suspended again for the same lack as before", async () => {
  const deps = newDeps();
  const { owner, member, sales, pricing, agentId, rooms } = await acme(deps);
  const seq = await lastSeq(deps, owner, rooms.deals);

  for (const collectionIds of [[pricing], [sales], [pricing]]) {
    expect((await knowing(deps, owner, agentId, collectionIds)).ok).toBe(true);
  }

  expect(
    (await eventsAfter(deps, owner, rooms.deals, seq)).filter(
      ([type]) => type !== "collection.removed" && type !== "collection.added",
    ),
  ).toEqual([
    ["agent.suspended", ["Pricing"], [member.userId]],
    ["agent.reinstated", "Atlas", agentId],
    ["agent.suspended", ["Pricing"], [member.userId]],
  ]);
  expect(await findRoomAgentStatus(deps.db, owner, rooms.deals, agentId)).toBe("suspended");
});

// fails if: a page without an agent's suspension asks the Library what the person reads, or one with it asks about
// anything but its Collections
it("the log asks what the person reads only about the Collections of the suspensions on the page", async () => {
  const deps = newDeps();
  const { owner, pricing, agentId, rooms } = await acme(deps);
  const asked: string[][] = [];
  const reader: typeof readableCollections = async (tx, auth, collectionIds) => {
    asked.push(collectionIds);
    return readableCollections(tx, auth, collectionIds);
  };
  const before = await lastSeq(deps, owner, rooms.deals);
  const quiet = await listRoomEvents({ ...deps, readableCollections: reader }, owner, {
    roomId: rooms.deals,
    limit: 50,
  });
  expect((await knowing(deps, owner, agentId, [pricing])).ok).toBe(true);

  const page = await listRoomEvents({ ...deps, readableCollections: reader }, owner, {
    roomId: rooms.deals,
    after: before,
    limit: 50,
  });

  expect(quiet.ok && page.ok).toBe(true);
  expect(asked).toEqual([[pricing]]);
});

// fails if: a person following the Room live is told the name of a Collection they do not read (N1, by the stream)
it("a member following the Room live reads an agent's suspension counting what they do not read", async () => {
  const deps = newDeps();
  const { owner, member, pricing, agentId, rooms } = await acme(deps);
  const seq = await lastSeq(deps, owner, rooms.deals);
  expect((await knowing(deps, owner, agentId, [pricing])).ok).toBe(true);
  const follow = await followRoom({ ...deps, readableCollections }, member, { roomId: rooms.deals, lastSeenSeq: seq });
  if (!follow.ok) throw new Error(follow.error.code);
  const seen = Promise.withResolvers<unknown>();
  try {
    follow.value.start({
      deliver: async (_roomId, events) => {
        const suspension = events.find((event) => event.type === "agent.suspended");
        if (suspension?.type === "agent.suspended") {
          seen.resolve([suspension.payload.collections, suspension.payload.hiddenCollectionCount]);
        }
      },
      end: async () => seen.reject(new Error("ended")),
      fail: (_roomId, error) => seen.reject(error),
      presence: async () => undefined,
      typing: async () => undefined,
    });

    expect(await seen.promise).toEqual([[], 1]);
  } finally {
    await follow.value.stop();
  }
});

// fails if: the edit holds the agent's row so strongly that a row pointing to the agent waits for it: queueing a run,
// holding the Room, would wait for the edit while the edit waits for the Room (deadlock detected)
it("a run of the agent queued holding the Room goes ahead while an edit of the agent waits for that Room", async () => {
  const deps = newDeps();
  const { owner, pricing, agentId, rooms } = await acme(deps);
  const asked = await postMessage(deps, owner, { roomId: rooms.launch, eventId: randomUUID(), text: "Go." });
  if (!asked.ok) throw new Error(asked.error.code);

  const { queueing, editing } = await holdingRoom(rooms.launch, async () => {
    const queueing = await startAndWait(1, () =>
      queueRuns(deps, owner, { roomId: rooms.launch, triggerSeq: asked.value.event.seq, agentIds: [agentId] }),
    );
    const editing = await startAndWait(2, () => knowing(deps, owner, agentId, [pricing]));
    return { queueing, editing };
  });

  expect(await queueing.pending).toHaveLength(1);
  expect((await editing.pending).ok).toBe(true);
  expect(await collectionsIn(deps, owner, rooms.launch)).toEqual([pricing]);
});
