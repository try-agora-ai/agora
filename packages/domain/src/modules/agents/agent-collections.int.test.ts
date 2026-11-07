import { expect, it } from "vitest";
import type { Clock } from "../../platform/clock.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { lockWaiters, startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { ATLAS } from "../../testing/runs.ts";
import { testWorker } from "../../testing/worker.ts";
import { setAgentPermission } from "../identity/index.ts";
import { createCollection, grantAccess, removeCollection } from "../library/index.ts";
import { archiveAgent } from "./archive-agent.ts";
import { createAgent } from "./create-agent.ts";
import { editAgent } from "./edit-agent.ts";
import { getAgent } from "./get-agent.ts";
import { listAgents } from "./list-agents.ts";
import { restoreAgent } from "./restore-agent.ts";

// #753 (ADR-0082): the knowledge of an agent is the Collections of its version, chosen as its Tools are.

type TestDeps = ReturnType<typeof makeTestDeps>;
type Auth = Parameters<typeof createCollection>[1];

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };

/** A clock the test moves by hand, so a Collection made later has a later id. */
function movableClock(iso: string): Clock & { advance(ms: number): void } {
  let now = new Date(iso).getTime();
  return { now: () => new Date(now), advance: (ms) => (now += ms) };
}

async function collectionOf(deps: TestDeps, auth: Auth, name: string) {
  const created = await createCollection(deps, auth, { name, items: [] });
  if (!created.ok) throw new Error(created.error.code);
  return created.value.id;
}

const knowledge = (result: Awaited<ReturnType<typeof editAgent>>) =>
  result.ok
    ? {
        version: result.value.version,
        collections: result.value.collections,
        hidden: result.value.hiddenCollectionCount,
      }
    : result.error.code;

// fails if: a Collection is not saved in a new version, an edit without Collections drops them, an empty list keeps
// them, or saving the same Collections writes a version
it("an agent is given Collections, keeps them on an edit without them, saves nothing for the same, and loses them with an empty list", async () => {
  const clock = movableClock("2026-10-31T10:00:00.000Z");
  const deps = makeTestDeps({ clock });
  const owner = await ownerOfNewWorkspace(deps, ada);
  // Made first, so its id comes first: the answer orders by name, where it comes last.
  const sales = await collectionOf(deps, owner.auth, "Sales playbook");
  clock.advance(1_000);
  const docs = await collectionOf(deps, owner.auth, "Product docs");
  const agent = await createAgent(deps, owner.auth, ATLAS);
  if (!agent.ok) throw new Error(agent.error.code);

  const given = await editAgent(deps, owner.auth, agent.value.id, { ...ATLAS, collectionIds: [sales, docs] });
  const same = await editAgent(deps, owner.auth, agent.value.id, { ...ATLAS, collectionIds: [docs, sales] });
  const kept = await editAgent(deps, owner.auth, agent.value.id, { ...ATLAS, instructions: "Answer in French." });
  const removed = await editAgent(deps, owner.auth, agent.value.id, {
    ...ATLAS,
    instructions: "Answer in French.",
    collectionIds: [],
  });

  const both = [
    { id: docs, name: "Product docs" },
    { id: sales, name: "Sales playbook" },
  ];
  expect(knowledge(given)).toEqual({ version: 2, collections: both, hidden: 0 });
  expect(knowledge(same)).toEqual({ version: 2, collections: both, hidden: 0 });
  expect(knowledge(kept)).toEqual({ version: 3, collections: both, hidden: 0 });
  expect(knowledge(removed)).toEqual({ version: 4, collections: [], hidden: 0 });
});

// fails if: a Collection of another workspace or one removed is saved, or the refusal writes part of the save
it("a Collection of another workspace or a removed one is refused whole, and nothing is written", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const other = await ownerOfNewWorkspace(deps, bob, "Globex");
  const sales = await collectionOf(deps, owner.auth, "Sales playbook");
  const gone = await collectionOf(deps, owner.auth, "Old notes");
  const theirs = await collectionOf(deps, other.auth, "Globex wiki");
  const removed = await removeCollection(deps, owner.auth, gone);
  if (!removed.ok) throw new Error(removed.error.code);
  const agent = await createAgent(deps, owner.auth, ATLAS);
  if (!agent.ok) throw new Error(agent.error.code);

  const foreign = await editAgent(deps, owner.auth, agent.value.id, {
    ...ATLAS,
    instructions: "Changed.",
    collectionIds: [sales, theirs],
  });
  const withRemoved = await editAgent(deps, owner.auth, agent.value.id, {
    ...ATLAS,
    instructions: "Changed.",
    collectionIds: [gone],
  });
  const created = await createAgent(deps, owner.auth, { ...ATLAS, name: "Scout", collectionIds: [theirs] });

  expect([knowledge(foreign), knowledge(withRemoved)]).toEqual(["collection_not_found", "collection_not_found"]);
  expect(created).toEqual({ ok: false, error: { code: "collection_not_found" } });
  const current = await getAgent(deps, owner.auth, agent.value.id);
  expect(current.ok && [current.value.version, current.value.instructions, current.value.collections]).toEqual([
    1,
    ATLAS.instructions,
    [],
  ]);
  const { agents } = await listAgents(deps, owner.auth);
  expect(agents.map((one) => one.name)).toEqual(["Atlas"]);
});

/** Ada is the Owner; Grace, a member allowed to create agents, created Atlas, which Ada gave "Sales playbook". */
async function gracesAtlas(deps: TestDeps) {
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");
  await setAgentPermission(deps, owner.auth, { userId: member.auth.userId, allowed: true });
  const sales = await collectionOf(deps, owner.auth, "Sales playbook");
  const docs = await collectionOf(deps, owner.auth, "Product docs");
  const agent = await createAgent(deps, member.auth, ATLAS);
  if (!agent.ok) throw new Error(agent.error.code);
  const given = await editAgent(deps, owner.auth, agent.value.id, { ...ATLAS, collectionIds: [sales] });
  if (!given.ok) throw new Error(given.error.code);
  return { owner, member, sales, docs, agentId: agent.value.id };
}

// fails if: someone who does not read a Collection of the current version or of the new one saves the agent
it("a member who does not read every Collection of the agent, before and after, cannot save it", async () => {
  const deps = makeTestDeps();
  const { owner, member, sales, docs, agentId } = await gracesAtlas(deps);
  await grantAccess(deps, owner.auth, { collectionId: docs, userId: member.auth.userId });

  const unreadCurrent = await editAgent(deps, member.auth, agentId, {
    ...ATLAS,
    instructions: "Answer in French.",
    collectionIds: [docs],
  });
  const unreadNew = await createAgent(deps, member.auth, { ...ATLAS, name: "Scout", collectionIds: [sales] });
  await grantAccess(deps, owner.auth, { collectionId: sales, userId: member.auth.userId });
  const readable = await editAgent(deps, member.auth, agentId, { ...ATLAS, collectionIds: [sales, docs] });

  expect(knowledge(unreadCurrent)).toBe("knowledge_forbidden");
  expect(unreadNew).toEqual({ ok: false, error: { code: "knowledge_forbidden" } });
  expect(readable.ok && readable.value.version).toBe(3);
});

// fails if: the agent shows a person who does not read all it knows the name of a Collection (#945: it is not shown at
// all), or does not name every Collection to who reads them
it("the agent shows a person the names of its Collections only once they read all of them", async () => {
  const deps = makeTestDeps();
  const { owner, member, sales, docs, agentId } = await gracesAtlas(deps);
  const given = await editAgent(deps, owner.auth, agentId, { ...ATLAS, collectionIds: [sales, docs] });
  if (!given.ok) throw new Error(given.error.code);
  await grantAccess(deps, owner.auth, { collectionId: docs, userId: member.auth.userId });
  const scout = await createAgent(deps, owner.auth, { ...ATLAS, name: "Scout" });
  if (!scout.ok) throw new Error(scout.error.code);

  const hidden = await getAgent(deps, member.auth, agentId);
  const before = (await listAgents(deps, member.auth)).agents;
  await grantAccess(deps, owner.auth, { collectionId: sales, userId: member.auth.userId });
  const seen = await getAgent(deps, member.auth, agentId);

  expect(hidden).toEqual({ ok: false, error: { code: "agent_not_found" } });
  expect(before.map((agent) => agent.name)).toEqual(["Scout"]);
  expect(seen.ok && [seen.value.collections, seen.value.hiddenCollectionCount]).toEqual([
    [
      { id: docs, name: "Product docs" },
      { id: sales, name: "Sales playbook" },
    ],
    0,
  ]);
  expect(JSON.stringify(deps.logger.lines)).not.toContain("Sales playbook");
  expect(JSON.stringify(deps.logger.lines)).not.toContain("Product docs");
});

// fails if: a Collection removed after it was chosen still shows, or keeps the agent from being saved. #754: an
// active agent's Collection is not removed, so the agent was archived while it was.
it("a Collection removed while the agent was archived no longer shows, and an edit without Collections drops it", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const sales = await collectionOf(deps, owner.auth, "Sales playbook");
  const docs = await collectionOf(deps, owner.auth, "Product docs");
  const agent = await createAgent(deps, owner.auth, { ...ATLAS, collectionIds: [sales, docs] });
  if (!agent.ok) throw new Error(agent.error.code);
  const archived = await archiveAgent(deps, owner.auth, agent.value.id);
  if (!archived.ok) throw new Error(archived.error.code);
  const removed = await removeCollection(deps, owner.auth, sales);
  if (!removed.ok) throw new Error(removed.error.code);
  const restored = await restoreAgent(deps, owner.auth, agent.value.id, {});
  if (!restored.ok) throw new Error(restored.error.code);

  const shown = await getAgent(deps, owner.auth, agent.value.id);
  const edited = await editAgent(deps, owner.auth, agent.value.id, { ...ATLAS, instructions: "Answer in French." });

  expect(shown.ok && [shown.value.collections, shown.value.hiddenCollectionCount]).toEqual([
    [{ id: docs, name: "Product docs" }],
    0,
  ]);
  expect(knowledge(edited)).toEqual({ version: 2, collections: [{ id: docs, name: "Product docs" }], hidden: 0 });
});

// fails if: restoring under a new name writes a version without the agent's Collections
it("restoring an agent under a new name keeps its Collections", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const sales = await collectionOf(deps, owner.auth, "Sales playbook");
  const agent = await createAgent(deps, owner.auth, { ...ATLAS, collectionIds: [sales] });
  if (!agent.ok) throw new Error(agent.error.code);
  const archived = await archiveAgent(deps, owner.auth, agent.value.id);
  if (!archived.ok) throw new Error(archived.error.code);

  const restored = await restoreAgent(deps, owner.auth, agent.value.id, { name: "Atlas 2" });

  expect(knowledge(restored)).toEqual({ version: 2, collections: [{ id: sales, name: "Sales playbook" }], hidden: 0 });
});

// fails if: the Collections a version was given can be changed or deleted by any path, SQL included, or one is given
// twice to the same version
it("the database refuses to change or delete the Collections of a version", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const sales = await collectionOf(deps, owner.auth, "Sales playbook");
  const agent = await createAgent(deps, owner.auth, { ...ATLAS, collectionIds: [sales] });
  if (!agent.ok) throw new Error(agent.error.code);

  await expect(
    deps.db.$client.query("update agent_version_collection set created_at = now() where agent_id = $1", [
      agent.value.id,
    ]),
  ).rejects.toThrow(/agent_version_collection only receives inserts: UPDATE refused/);
  await expect(
    deps.db.$client.query("delete from agent_version_collection where agent_id = $1", [agent.value.id]),
  ).rejects.toThrow(/agent_version_collection only receives inserts: DELETE refused/);
  await expect(
    deps.db.$client.query(
      `insert into agent_version_collection (id, workspace_id, agent_id, agent_version_id, collection_id, created_at)
       select gen_random_uuid(), workspace_id, agent_id, agent_version_id, collection_id, now()
       from agent_version_collection where agent_id = $1`,
      [agent.value.id],
    ),
  ).rejects.toThrow(/agent_version_collection_agent_version_id_collection_id_key/);
});

// fails if: a save decides on a Collection a removal in progress is taking away, so the agent is given a Collection
// that no longer exists (N1 of the review of #753)
it("a save waits for a removal of the Collection in progress, and then refuses it", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const sales = await collectionOf(deps, owner.auth, "Sales playbook");
  const agent = await createAgent(deps, owner.auth, ATLAS);
  if (!agent.ok) throw new Error(agent.error.code);
  // A removal that took the Collection's row and has not committed yet.
  const remover = await testWorker().db.$client.connect();
  let saving: { pending: ReturnType<typeof editAgent> };
  try {
    await remover.query("begin");
    await remover.query("select id from collection where id = $1 for update", [sales]);
    await remover.query("update collection set status = 'removed', removed_at = now() where id = $1", [sales]);

    saving = await startAndWait(1, () =>
      editAgent(deps, owner.auth, agent.value.id, { ...ATLAS, collectionIds: [sales] }),
    );
    expect(await lockWaiters()).toBe(1);
    await remover.query("commit");
  } finally {
    remover.release();
  }

  expect(await saving.pending).toEqual({ ok: false, error: { code: "collection_not_found" } });
});
