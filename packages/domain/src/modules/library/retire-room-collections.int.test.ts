import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { agentKnows, linkedByAdminBefore } from "../../testing/library.ts";
import { personIn } from "../../testing/people.ts";
import { memberOfRoom, mentionOf, roomWithAgent } from "../../testing/runs.ts";
import {
  addRoomMember,
  findPermissionsVersion,
  findRoomAgentStatus,
  listRoomEvents,
  postMessage,
} from "../rooms/index.ts";
import { changeRunState, postRunReply, queueRuns } from "../runs/index.ts";
import { createCollection } from "./create-collection.ts";
import { entryAccess, findRequiredCollectionIds } from "./entry-requirement.ts";
import { grantAccess } from "./grant-access.ts";
import { retireRoomCollections } from "./retire-room-collections.ts";
import { listRoomCollectionRecords } from "./room-collections.repo.ts";

// #758 (ADR-0082): the links admins made before the knowledge moved to the agents leave the Rooms, once.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };
const cal = { subject: "google-cal", email: "cal@acme.test", name: "Cal" };

async function collectionOf(deps: TestDeps, owner: AuthContext, name: string) {
  const created = await createCollection(deps, owner, { name, items: [] });
  if (!created.ok) throw new Error(created.error.code);
  return created.value.id;
}

/** The Room's Collection events, as type, author, name, agent and reason. */
async function collectionEvents(deps: TestDeps, viewer: AuthContext, roomId: string) {
  const page = await listRoomEvents(deps, viewer, { roomId, limit: 100 });
  if (!page.ok) throw new Error(page.error.code);
  return page.value.events.flatMap((event) =>
    event.type === "collection.added" || event.type === "collection.removed"
      ? [
          [
            event.type,
            event.author.type,
            event.payload.name,
            event.payload.agentId ?? null,
            event.payload.reason ?? null,
          ],
        ]
      : [],
  );
}

async function versionOf(deps: TestDeps, viewer: AuthContext, roomId: string) {
  const version = await findPermissionsVersion(deps.db, viewer, roomId);
  if (version === undefined) throw new Error("the Room has no version of its permissions");
  return version;
}

/** Ada asks Atlas in the Room and its run posts a reply there: an agent's answer in the log. */
async function agentAnswers(deps: TestDeps, owner: AuthContext, roomId: string, agentId: string) {
  const asked = await postMessage(deps, owner, {
    roomId,
    eventId: randomUUID(),
    text: "@Atlas go",
    ...mentionOf("@Atlas go", agentId),
  });
  if (!asked.ok) throw new Error(asked.error.code);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: asked.value.event.seq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  await changeRunState(deps, owner, { runId: run.runId, status: "working" });
  const posted = await postRunReply(deps, owner, { runId: run.runId, text: "Done." });
  if (!posted.ok) throw new Error(posted.error.code);
}

// fails if: a second run, or two runs at once, write `collection.removed` again or move the version again; the event is
// not the system's with the reason; or an agent's row of the same Collection goes too
it("running it twice, and twice at once, writes each link's removal once, as the system, and keeps the agents' rows", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const sales = await collectionOf(deps, owner, "Sales playbook");
  const pricing = await collectionOf(deps, owner, "Pricing");
  await agentKnows(deps, owner, agentId, [sales]);
  await linkedByAdminBefore(deps, owner, roomId, sales, "Sales playbook");
  await linkedByAdminBefore(deps, owner, roomId, pricing, "Pricing");
  const before = await versionOf(deps, owner, roomId);

  expect(await retireRoomCollections(deps)).toEqual({ removed: 2 });
  const [again, atOnce] = await Promise.all([retireRoomCollections(deps), retireRoomCollections(deps)]);
  expect([again, atOnce]).toEqual([{ removed: 0 }, { removed: 0 }]);
  expect(await retireRoomCollections(deps)).toEqual({ removed: 0 });

  const events = await collectionEvents(deps, owner, roomId);
  expect(events.slice(0, 3)).toEqual([
    ["collection.added", "user", "Sales playbook", agentId, null],
    ["collection.added", "user", "Sales playbook", null, null],
    ["collection.added", "user", "Pricing", null, null],
  ]);
  // In the order of the Collections' ids, the order of their locks (ADR-0026), which the test does not choose.
  expect(events.slice(3).sort()).toEqual([
    ["collection.removed", "system", "Pricing", null, "knowledge_moved_to_agents"],
    ["collection.removed", "system", "Sales playbook", null, "knowledge_moved_to_agents"],
  ]);
  expect(await versionOf(deps, owner, roomId)).toBe(before + 2);
  expect((await listRoomCollectionRecords(deps.db, owner, roomId)).map((record) => record.name)).toEqual([
    "Sales playbook",
  ]);
});

// fails if: two runs at once both find the same link before either marks it removed
it("two runs started together remove each link once", async () => {
  const deps = makeTestDeps();
  const { owner, roomId } = await roomWithAgent(deps, ada);
  const sales = await collectionOf(deps, owner, "Sales playbook");
  await linkedByAdminBefore(deps, owner, roomId, sales, "Sales playbook");

  const runs = await Promise.all([retireRoomCollections(deps), retireRoomCollections(deps)]);

  expect(runs.map((run) => run.removed).sort()).toEqual([0, 1]);
  expect(await collectionEvents(deps, owner, roomId)).toEqual([
    ["collection.added", "user", "Sales playbook", null, null],
    ["collection.removed", "system", "Sales playbook", null, "knowledge_moved_to_agents"],
  ]);
});

// fails if: the command suspends anyone, or drops from the entry requirement a Collection an agent answered with
// while it was linked (P9), or keeps one nobody answered with
it("nobody is suspended, and a Collection an agent answered with stays in the entry requirement (P9)", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const answered = await collectionOf(deps, owner, "Answered");
  const unanswered = await collectionOf(deps, owner, "Unanswered");
  const member = await memberOfRoom(deps, owner, roomId, cal);
  await grantAccess(deps, owner, { collectionId: answered, userId: member.userId });
  await grantAccess(deps, owner, { collectionId: unanswered, userId: member.userId });
  await linkedByAdminBefore(deps, owner, roomId, answered, "Answered");
  await agentAnswers(deps, owner, roomId, agentId);
  await linkedByAdminBefore(deps, owner, roomId, unanswered, "Unanswered");

  expect(await retireRoomCollections(deps)).toEqual({ removed: 2 });

  expect(await findRequiredCollectionIds(deps.db, owner, roomId)).toEqual([answered]);
  expect(await findRoomAgentStatus(deps.db, owner, roomId, agentId)).toBe("active");
  const page = await listRoomEvents(deps, owner, { roomId, limit: 100 });
  if (!page.ok) throw new Error(page.error.code);
  expect(page.value.events.filter((event) => event.type.endsWith(".suspended"))).toEqual([]);
  // P9 holds after it too: a person without a grant to the answered Collection is refused, one with it enters.
  const without = await personIn(deps, owner.workspaceId, bob, "member");
  const refused = await addRoomMember(
    deps,
    owner,
    { roomId, eventId: randomUUID(), userId: without.auth.userId },
    entryAccess,
  );
  expect(refused).toEqual({
    ok: false,
    error: { code: "missing_access", collections: [{ collectionId: answered, name: "Answered" }] },
  });
});

// fails if: the command misses another workspace's links, or writes one workspace's removal in another's Room
it("it retires the links of every workspace, each in its own Rooms", async () => {
  const deps = makeTestDeps();
  const acme = await roomWithAgent(deps, ada);
  const globex = await roomWithAgent(deps, bob);
  const acmeSales = await collectionOf(deps, acme.owner, "Acme sales");
  const globexSales = await collectionOf(deps, globex.owner, "Globex sales");
  await linkedByAdminBefore(deps, acme.owner, acme.roomId, acmeSales, "Acme sales");
  await linkedByAdminBefore(deps, globex.owner, globex.roomId, globexSales, "Globex sales");

  expect(await retireRoomCollections(deps)).toEqual({ removed: 2 });

  expect(await collectionEvents(deps, acme.owner, acme.roomId)).toEqual([
    ["collection.added", "user", "Acme sales", null, null],
    ["collection.removed", "system", "Acme sales", null, "knowledge_moved_to_agents"],
  ]);
  expect(await collectionEvents(deps, globex.owner, globex.roomId)).toEqual([
    ["collection.added", "user", "Globex sales", null, null],
    ["collection.removed", "system", "Globex sales", null, "knowledge_moved_to_agents"],
  ]);
});
