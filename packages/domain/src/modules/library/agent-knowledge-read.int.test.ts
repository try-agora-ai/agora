import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { ATLAS } from "../../testing/runs.ts";
import { testWorker } from "../../testing/worker.ts";
import { archiveAgent, createAgent, editAgent, getAgent } from "../agents/index.ts";
import { setAgentPermission } from "../identity/index.ts";
import {
  addRoomAgent,
  addRoomMember,
  createRoom,
  listPresentRoomAgents,
  listRoomEvents,
  removeRoomAgent,
} from "../rooms/index.ts";
import { changeWorkspaceRole } from "./change-workspace-role.ts";
import { createCollection } from "./create-collection.ts";
import { entryAccess } from "./entry-requirement.ts";
import { grantAccess } from "./grant-access.ts";
import { listRoomAgentKnowledge } from "./list-room-agent-knowledge.ts";
import { previewAgentKnowledgeImpact } from "./preview-agent-knowledge-impact.ts";
import { removeCollection } from "./remove-collection.ts";
import { revokeAccess } from "./revoke-access.ts";

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bruno = { subject: "google-bruno", email: "bruno@acme.test", name: "Bruno" };
const cal = { subject: "google-cal", email: "cal@acme.test", name: "Cal" };
const zed = { subject: "google-zed", email: "zed@globex.test", name: "Zed" };

async function scenario() {
  const deps = makeTestDeps();
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  const { auth: member } = await personIn(deps, owner.workspaceId, bruno, "member");
  const madeRoom = await createRoom(deps, owner, { name: "Launch" });
  const sales = await createCollection(deps, owner, { name: "Sales playbook", items: [] });
  const pricing = await createCollection(deps, owner, { name: "Pricing", items: [] });
  const agent = await createAgent(deps, owner, ATLAS);
  if (!madeRoom.ok || !sales.ok || !pricing.ok || !agent.ok) throw new Error("The scenario was not created");
  const roomId = madeRoom.value.id;
  const agentId = agent.value.id;
  expect(
    (await addRoomMember(deps, owner, { roomId, eventId: randomUUID(), userId: member.userId }, entryAccess)).ok,
  ).toBe(true);
  expect((await addRoomAgent(deps, owner, { roomId, agentId, eventId: randomUUID() })).ok).toBe(true);
  return { deps, owner, member, roomId, agentId, sales: sales.value.id, pricing: pricing.value.id };
}

// fails if: a partial grant keeps an old reason, pairs a person's missing access with somebody else, or leaks a hidden Collection
it("reads current missing access per person and redacts each unreadable Collection", async () => {
  const { deps, owner, member, roomId, agentId, sales, pricing } = await scenario();
  const { auth: other } = await personIn(deps, owner.workspaceId, cal, "member");
  expect(
    (await addRoomMember(deps, owner, { roomId, eventId: randomUUID(), userId: other.userId }, entryAccess)).ok,
  ).toBe(true);
  expect((await editAgent(deps, owner, agentId, { ...ATLAS, collectionIds: [sales, pricing] })).ok).toBe(true);
  expect((await grantAccess(deps, owner, { collectionId: sales, userId: member.userId })).ok).toBe(true);
  expect((await grantAccess(deps, owner, { collectionId: pricing, userId: other.userId })).ok).toBe(true);
  const before = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  const read = await listRoomAgentKnowledge(deps, owner, roomId);
  expect(read.ok && read.value.agents).toEqual([
    {
      agentId,
      name: "Atlas",
      archived: false,
      status: "suspended",
      missingAccess: expect.arrayContaining([
        {
          userId: member.userId,
          name: "Bruno",
          collections: [{ id: pricing, name: "Pricing" }],
          hiddenCollectionCount: 0,
        },
        {
          userId: other.userId,
          name: "Cal",
          collections: [{ id: sales, name: "Sales playbook" }],
          hiddenCollectionCount: 0,
        },
      ]),
    },
  ]);
  expect(read.ok && read.value.agents[0]?.missingAccess).toHaveLength(2);
  const redacted = await listRoomAgentKnowledge(deps, member, roomId);
  expect(redacted.ok && redacted.value.agents[0]?.missingAccess).toEqual(
    expect.arrayContaining([
      { userId: member.userId, name: "Bruno", collections: [], hiddenCollectionCount: 1 },
      {
        userId: other.userId,
        name: "Cal",
        collections: [{ id: sales, name: "Sales playbook" }],
        hiddenCollectionCount: 0,
      },
    ]),
  );
  expect(JSON.stringify(redacted)).not.toContain(pricing);
  expect(JSON.stringify(redacted)).not.toContain("Pricing");
  expect(await listRoomEvents(deps, owner, { roomId, limit: 50 })).toEqual(before);
});

// fails if: the draft is replaced by saved knowledge, hidden Rooms are named, or preview changes the version or Room log
it("previews proposed knowledge in visible Rooms and only counts the other Rooms", async () => {
  const { deps, owner, member, roomId, agentId, sales, pricing } = await scenario();
  const { auth: otherOwner } = await personIn(deps, owner.workspaceId, cal, "owner");
  const privateRoom = await createRoom(deps, otherOwner, { name: "Hidden board canary" });
  const aloneRoom = await createRoom(deps, owner, { name: "Board" });
  if (!privateRoom.ok || !aloneRoom.ok) throw new Error("The additional Rooms were not created");
  for (const [auth, room] of [
    [otherOwner, privateRoom.value],
    [owner, aloneRoom.value],
  ] as const) {
    expect((await addRoomAgent(deps, auth, { roomId: room.id, agentId, eventId: randomUUID() })).ok).toBe(true);
  }
  expect((await grantAccess(deps, owner, { collectionId: sales, userId: member.userId })).ok).toBe(true);
  expect((await editAgent(deps, owner, agentId, { ...ATLAS, collectionIds: [sales] })).ok).toBe(true);
  const before = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  const preview = await previewAgentKnowledgeImpact(deps, owner, { agentId, collectionIds: [pricing] });
  expect(preview).toEqual({
    ok: true,
    value: {
      rooms: [
        { id: aloneRoom.value.id, name: "Board", currentStatus: "active", status: "active", missingAccess: [] },
        {
          id: roomId,
          name: "Launch",
          currentStatus: "active",
          status: "suspended",
          missingAccess: [
            {
              userId: member.userId,
              name: "Bruno",
              collections: [{ id: pricing, name: "Pricing" }],
              hiddenCollectionCount: 0,
            },
          ],
        },
      ],
      otherRooms: 1,
    },
  });
  expect(JSON.stringify(preview)).not.toContain("Hidden board canary");
  expect(JSON.stringify(preview)).not.toContain(privateRoom.value.id);
  const saved = await getAgent(deps, owner, agentId);
  expect(saved.ok && [saved.value.version, saved.value.collections]).toEqual([
    2,
    [{ id: sales, name: "Sales playbook" }],
  ]);
  expect(await listRoomEvents(deps, owner, { roomId, limit: 50 })).toEqual(before);
});

// fails if: another workspace or a member without editing permission can read an impact, or use a foreign/removed Collection
it("refuses cross-workspace and unauthorized reads without revealing the resources", async () => {
  const { deps, owner, member, roomId, agentId } = await scenario();
  const { auth: outsider } = await ownerOfNewWorkspace(deps, zed, "Globex");
  const foreign = await createCollection(deps, outsider, { name: "Foreign canary", items: [] });
  const removed = await createCollection(deps, owner, { name: "Removed", items: [] });
  if (!foreign.ok || !removed.ok) throw new Error("The Collections were not created");
  expect((await removeCollection(deps, owner, removed.value.id)).ok).toBe(true);
  expect(await listRoomAgentKnowledge(deps, outsider, roomId)).toEqual({
    ok: false,
    error: { code: "room_not_found" },
  });
  expect(await listPresentRoomAgents(deps.db, outsider, roomId)).toEqual([]);
  for (const auth of [outsider, member]) {
    expect(await previewAgentKnowledgeImpact(deps, auth, { agentId, collectionIds: [] })).toEqual({
      ok: false,
      error: { code: "agent_not_found" },
    });
  }
  for (const collectionId of [foreign.value.id, removed.value.id]) {
    expect(await previewAgentKnowledgeImpact(deps, owner, { agentId, collectionIds: [collectionId] })).toEqual({
      ok: false,
      error: { code: "collection_not_found" },
    });
  }
});

// fails if: a creator who can manage agents previews knowledge they cannot read, before or after the proposed change
it("requires the creator to read both saved and proposed knowledge using their current permission", async () => {
  const { deps, owner, member, pricing } = await scenario();
  expect((await setAgentPermission(deps, owner, { userId: member.userId, allowed: true })).ok).toBe(true);
  const made = await createAgent(deps, member, { ...ATLAS, name: "Bruno's agent" });
  if (!made.ok) throw new Error(made.error.code);
  const input = { agentId: made.value.id, collectionIds: [pricing] };
  expect(await previewAgentKnowledgeImpact(deps, member, input)).toEqual({
    ok: false,
    error: { code: "agent_not_found" },
  });
  expect((await grantAccess(deps, owner, { collectionId: pricing, userId: member.userId })).ok).toBe(true);
  expect(await previewAgentKnowledgeImpact(deps, member, input)).toEqual({
    ok: true,
    value: { rooms: [], otherRooms: 0 },
  });
  expect(
    (await editAgent(deps, member, made.value.id, { ...ATLAS, name: "Bruno's agent", collectionIds: [pricing] })).ok,
  ).toBe(true);
  expect((await revokeAccess(deps, owner, { collectionId: pricing, userId: member.userId })).ok).toBe(true);
  expect(await previewAgentKnowledgeImpact(deps, member, { ...input, collectionIds: [] })).toEqual({
    ok: false,
    error: { code: "agent_not_found" },
  });
});

// fails if: empty proposed knowledge cannot return a suspended agent, or the read model keeps an agent after removal
it("previews a return without saving and reads active and removed agents correctly", async () => {
  const { deps, owner, member, roomId, agentId, sales } = await scenario();
  expect((await editAgent(deps, owner, agentId, { ...ATLAS, collectionIds: [sales] })).ok).toBe(true);
  const preview = await previewAgentKnowledgeImpact(deps, owner, { agentId, collectionIds: [] });
  expect(preview).toEqual({
    ok: true,
    value: {
      rooms: [{ id: roomId, name: "Launch", currentStatus: "suspended", status: "active", missingAccess: [] }],
      otherRooms: 0,
    },
  });
  expect((await grantAccess(deps, owner, { collectionId: sales, userId: member.userId })).ok).toBe(true);
  expect(await listRoomAgentKnowledge(deps, owner, roomId)).toEqual({
    ok: true,
    value: { agents: [{ agentId, name: "Atlas", archived: false, status: "active", missingAccess: [] }] },
  });
  expect((await archiveAgent(deps, owner, agentId)).ok).toBe(true);
  expect(await previewAgentKnowledgeImpact(deps, owner, { agentId, collectionIds: [] })).toEqual({
    ok: false,
    error: { code: "agent_archived" },
  });
  const archived = await listRoomAgentKnowledge(deps, owner, roomId);
  expect(archived.ok && archived.value.agents[0]?.archived).toBe(true);
  expect((await removeRoomAgent(deps, owner, { roomId, agentId, eventId: randomUUID() })).ok).toBe(true);
  expect(await listRoomAgentKnowledge(deps, owner, roomId)).toEqual({ ok: true, value: { agents: [] } });
});

// fails if: a person's old member role still counts as missing access after they become an Owner
it("uses current workspace roles instead of the role that caused the suspension", async () => {
  const { deps, owner, member, roomId, agentId, sales } = await scenario();
  expect((await editAgent(deps, owner, agentId, { ...ATLAS, collectionIds: [sales] })).ok).toBe(true);
  expect((await changeWorkspaceRole(deps, owner, { userId: member.userId, role: "owner" })).ok).toBe(true);
  expect(await listRoomAgentKnowledge(deps, owner, roomId)).toEqual({
    ok: true,
    value: { agents: [{ agentId, name: "Atlas", archived: false, status: "suspended", missingAccess: [] }] },
  });
});

// fails if: removed knowledge remains a current reason because an older event still names it
it("omits removed knowledge from the current reason of an archived suspended agent", async () => {
  const { deps, owner, roomId, agentId, sales } = await scenario();
  expect((await editAgent(deps, owner, agentId, { ...ATLAS, collectionIds: [sales] })).ok).toBe(true);
  expect((await archiveAgent(deps, owner, agentId)).ok).toBe(true);
  expect((await removeCollection(deps, owner, sales)).ok).toBe(true);
  expect(await listRoomAgentKnowledge(deps, owner, roomId)).toEqual({
    ok: true,
    value: { agents: [{ agentId, name: "Atlas", archived: true, status: "suspended", missingAccess: [] }] },
  });
});

async function holdingKnowledge<T>(race: () => Promise<T>) {
  const holder = await testWorker().db.$client.connect();
  try {
    await holder.query("begin");
    await holder.query("lock table agent_version_collection in access exclusive mode");
    try {
      return await race();
    } finally {
      await holder.query("rollback");
    }
  } finally {
    holder.release();
  }
}

// fails if: a role change between membership/knowledge/access reads mixes two permission snapshots
it.each(["current", "proposed"] as const)(
  "reads %s knowledge in one snapshot across a concurrent promotion",
  async (reading) => {
    const { deps, owner, member, roomId, agentId, sales } = await scenario();
    expect((await editAgent(deps, owner, agentId, { ...ATLAS, collectionIds: [sales] })).ok).toBe(true);
    const read = async () => {
      if (reading === "current") {
        const result = await listRoomAgentKnowledge(deps, owner, roomId);
        return result.ok ? result.value.agents[0]?.missingAccess : result.error.code;
      }
      const result = await previewAgentKnowledgeImpact(deps, owner, { agentId, collectionIds: [sales] });
      return result.ok ? result.value.rooms[0]?.missingAccess : result.error.code;
    };
    const started = await holdingKnowledge(async () => {
      const waiting = await startAndWait(1, read);
      expect((await changeWorkspaceRole(deps, owner, { userId: member.userId, role: "owner" })).ok).toBe(true);
      return waiting;
    });
    expect(await started.pending).toEqual([
      {
        userId: member.userId,
        name: "Bruno",
        collections: [{ id: sales, name: "Sales playbook" }],
        hiddenCollectionCount: 0,
      },
    ]);
    expect(await read()).toEqual([]);
  },
);

// fails if: one suspended agent makes every agent in the Room look suspended
it("keeps an active agent distinct from a suspended agent in the same Room", async () => {
  const { deps, owner, roomId, agentId, sales } = await scenario();
  const other = await createAgent(deps, owner, { ...ATLAS, name: "Beacon" });
  if (!other.ok) throw new Error(other.error.code);
  expect((await addRoomAgent(deps, owner, { roomId, agentId: other.value.id, eventId: randomUUID() })).ok).toBe(true);
  expect((await editAgent(deps, owner, agentId, { ...ATLAS, collectionIds: [sales] })).ok).toBe(true);
  const read = await listRoomAgentKnowledge(deps, owner, roomId);
  expect(read.ok && read.value.agents).toHaveLength(2);
  expect(read.ok && read.value.agents.map((agent) => [agent.name, agent.status]).sort()).toEqual([
    ["Atlas", "suspended"],
    ["Beacon", "active"],
  ]);
});
