import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { agentBringingIn } from "../../testing/library.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { ATLAS } from "../../testing/runs.ts";
import { archiveAgent, createAgent, editAgent } from "../agents/index.ts";
import { addRoomMember, createRoom, removeRoomAgent } from "../rooms/index.ts";
import { listCollectionRooms } from "./collection-rooms.ts";
import { createCollection } from "./create-collection.ts";
import { entryAccess } from "./entry-requirement.ts";
import { grantAccess } from "./grant-access.ts";

// #429: a Collection's "Used by", the Rooms it is in, named only where the person is a member, the others counted.
// #758 (ADR-0082): and the agents that know it now, named only when the person sees them.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const zed = { subject: "google-zed", email: "zed@globex.test", name: "Zed" };

async function collection(deps: TestDeps, owner: AuthContext, name: string) {
  const created = await createCollection(deps, owner, { name, items: [] });
  if (!created.ok) throw new Error(created.error.code);
  return created.value.id;
}

async function room(deps: TestDeps, admin: AuthContext, name: string) {
  const created = await createRoom(deps, admin, { name });
  if (!created.ok) throw new Error(created.error.code);
  return created.value.id;
}

/** ADR-0082: the Room uses `collectionId` once an agent that knows it enters. The agent's id. */
async function link(deps: TestDeps, admin: AuthContext, roomId: string, collectionId: string) {
  const { agentId, added } = await agentBringingIn(deps, admin, roomId, [collectionId]);
  if (!added.ok) throw new Error(added.error.code);
  return agentId;
}

const usedBy = (result: Awaited<ReturnType<typeof listCollectionRooms>>) =>
  result.ok
    ? { rooms: result.value.rooms.map((each) => each.name), otherRooms: result.value.otherRooms }
    : result.error.code;

// fails if: Used by names a Room the person is not a member of, leaves one out of the count, takes a Room the
// Collection left or another Collection's Room, or comes in another order than by name
it("names the Rooms the Collection is in where the person is a member, by name, and counts the others", async () => {
  const deps = makeTestDeps();
  const owner = (await ownerOfNewWorkspace(deps, ada)).auth;
  const member = (await personIn(deps, owner.workspaceId, bea, "member")).auth;
  const sales = await collection(deps, owner, "Sales playbook");
  const board = await collection(deps, owner, "Board materials");
  await grantAccess(deps, owner, { collectionId: sales, userId: member.userId });
  const pricing = await room(deps, owner, "pricing");
  const launch = await room(deps, owner, "Launch");
  const support = await room(deps, owner, "Support");
  const finance = await room(deps, owner, "Finance");
  const added = await addRoomMember(
    deps,
    owner,
    { roomId: launch, eventId: randomUUID(), userId: member.userId },
    entryAccess,
  );
  if (!added.ok) throw new Error(added.error.code);
  for (const roomId of [pricing, launch]) await link(deps, owner, roomId, sales);
  // The Collection left Support with the agent that brought it.
  const supportAgent = await link(deps, owner, support, sales);
  await removeRoomAgent(deps, owner, { roomId: support, eventId: randomUUID(), agentId: supportAgent });
  await link(deps, owner, finance, board);

  expect(usedBy(await listCollectionRooms(deps, owner, sales))).toEqual({
    rooms: ["Launch", "pricing"],
    otherRooms: 0,
  });
  expect(usedBy(await listCollectionRooms(deps, member, sales))).toEqual({ rooms: ["Launch"], otherRooms: 1 });
  expect(usedBy(await listCollectionRooms(deps, owner, await collection(deps, owner, "Unused")))).toEqual({
    rooms: [],
    otherRooms: 0,
  });
});

// fails if: someone who cannot see the Collection, or a person of another workspace, learns which Rooms it is in
it("a member without access and another workspace get the Collection as not found", async () => {
  const deps = makeTestDeps();
  const owner = (await ownerOfNewWorkspace(deps, ada)).auth;
  const member = (await personIn(deps, owner.workspaceId, bea, "member")).auth;
  const sales = await collection(deps, owner, "Sales playbook");
  await link(deps, owner, await room(deps, owner, "Launch"), sales);
  const outsider = (await ownerOfNewWorkspace(deps, zed, "Globex")).auth;
  await link(deps, outsider, await room(deps, outsider, "Launch"), await collection(deps, outsider, "Sales playbook"));

  expect(usedBy(await listCollectionRooms(deps, member, sales))).toBe("collection_not_found");
  expect(usedBy(await listCollectionRooms(deps, outsider, sales))).toBe("collection_not_found");
});

const agentsOf = (result: Awaited<ReturnType<typeof listCollectionRooms>>) =>
  result.ok
    ? { agents: result.value.agents.map((each) => each.name), otherAgents: result.value.otherAgents }
    : result.error.code;

async function agentKnowing(deps: TestDeps, owner: AuthContext, name: string, collectionIds: string[]) {
  const created = await createAgent(deps, owner, { ...ATLAS, name, collectionIds });
  if (!created.ok) throw new Error(created.error.code);
  return created.value.id;
}

// fails if: Used by leaves out an agent whose current version knows the Collection, takes one that knew it only in an
// older version or is archived, names an agent the person does not see (#945) instead of counting it, or another
// workspace's agent
it("names the agents whose current version knows the Collection that the person sees, and counts the others", async () => {
  const deps = makeTestDeps();
  const owner = (await ownerOfNewWorkspace(deps, ada)).auth;
  const member = (await personIn(deps, owner.workspaceId, bea, "member")).auth;
  const sales = await collection(deps, owner, "Sales playbook");
  const payroll = await collection(deps, owner, "Payroll");
  await grantAccess(deps, owner, { collectionId: sales, userId: member.userId });
  await agentKnowing(deps, owner, "Scout", [sales]);
  // Bea does not read Payroll, so she does not see Pax, which knows it too.
  await agentKnowing(deps, owner, "Pax", [sales, payroll]);
  const forgot = await agentKnowing(deps, owner, "Forgot", [sales]);
  expect((await editAgent(deps, owner, forgot, { ...ATLAS, name: "Forgot", collectionIds: [] })).ok).toBe(true);
  const archived = await agentKnowing(deps, owner, "Gone", [sales]);
  expect((await archiveAgent(deps, owner, archived)).ok).toBe(true);
  const outsider = (await ownerOfNewWorkspace(deps, zed, "Globex")).auth;
  await agentKnowing(deps, outsider, "Elsewhere", [await collection(deps, outsider, "Sales playbook")]);

  expect(agentsOf(await listCollectionRooms(deps, owner, sales))).toEqual({ agents: ["Pax", "Scout"], otherAgents: 0 });
  expect(agentsOf(await listCollectionRooms(deps, member, sales))).toEqual({ agents: ["Scout"], otherAgents: 1 });
});
