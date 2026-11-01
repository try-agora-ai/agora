import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Clock } from "../../platform/clock.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { ATLAS, memberOfRoom } from "../../testing/runs.ts";
import { createAgent } from "../agents/index.ts";
import {
  addRoomAgent,
  addRoomMember,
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
import { removeCollection } from "./remove-collection.ts";
import { listRoomCollectionRecords } from "./room-collections.repo.ts";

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
    },
  });
  expect(await listRoomAgentIds(deps.db, owner, roomId)).toEqual([]);
  expect(await roomCollections(deps, owner, roomId)).toEqual([]);
  expect(await eventsAfter(deps, owner, roomId, seq)).toEqual([]);
  expect(await versionOf(deps, owner, roomId)).toBe(version);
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
