import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { agentBringingIn } from "../../testing/library.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { createRoom, removeRoomAgent } from "../rooms/index.ts";
import { changeWorkspaceRole } from "./change-workspace-role.ts";
import { createCollection } from "./create-collection.ts";
import { grantAccess } from "./grant-access.ts";
import { listCollections } from "./list-collections.ts";
import { revokeAccess } from "./revoke-access.ts";

// #285, item 3 (founder's decision, 2026-10-20): the list of Collections says, for each one, how many people have
// access and how many Rooms it is in, from the list alone.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const hal = { subject: "google-hal", email: "hal@acme.test", name: "Hal" };
const ivy = { subject: "google-ivy", email: "ivy@acme.test", name: "Ivy" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };
const mona = { subject: "google-mona", email: "mona@globex.test", name: "Mona" };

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

const countsOf = (list: Awaited<ReturnType<typeof listCollections>>) =>
  list.collections.map((c) => ({ name: c.name, peopleWithAccess: c.peopleWithAccess, roomCount: c.roomCount }));

// fails if: a count takes a revoked grant, a grant of someone now an Owner, an unlinked Room or another workspace's
// rows, or a member is told the number of Rooms, which counts Rooms they are not in
it("an Owner reads, per Collection, the people given access and the Rooms it is in; a member reads neither", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const kept = await personIn(deps, owner.auth.workspaceId, grace, "member");
  const promoted = await personIn(deps, owner.auth.workspaceId, hal, "member");
  const revoked = await personIn(deps, owner.auth.workspaceId, ivy, "member");
  const sales = await collection(deps, owner.auth, "Sales playbook");
  await collection(deps, owner.auth, "Board materials");
  for (const person of [kept, promoted, revoked]) {
    await grantAccess(deps, owner.auth, { collectionId: sales, userId: person.auth.userId });
  }
  await revokeAccess(deps, owner.auth, { collectionId: sales, userId: revoked.auth.userId });
  // An Owner always has access: the grant Hal had as a member is not one more person.
  await changeWorkspaceRole(deps, owner.auth, { userId: promoted.auth.userId, role: "owner" });
  const launch = await room(deps, owner.auth, "Launch");
  const pricing = await room(deps, owner.auth, "Pricing");
  const support = await room(deps, owner.auth, "Support");
  for (const roomId of [launch, pricing]) await link(deps, owner.auth, roomId, sales);
  // The Collection left Support with the agent that brought it.
  const supportAgent = await link(deps, owner.auth, support, sales);
  await removeRoomAgent(deps, owner.auth, { roomId: support, eventId: randomUUID(), agentId: supportAgent });

  // Another workspace, with grants and Rooms of its own, changes nothing here.
  const other = await ownerOfNewWorkspace(deps, linus, "Globex");
  const otherMember = await personIn(deps, other.auth.workspaceId, mona, "member");
  const otherSales = await collection(deps, other.auth, "Sales playbook");
  await grantAccess(deps, other.auth, { collectionId: otherSales, userId: otherMember.auth.userId });
  await link(deps, other.auth, await room(deps, other.auth, "Launch"), otherSales);

  expect(countsOf(await listCollections(deps, owner.auth))).toEqual([
    { name: "Board materials", peopleWithAccess: 0, roomCount: 0 },
    { name: "Company", peopleWithAccess: 0, roomCount: 0 },
    { name: "Sales playbook", peopleWithAccess: 1, roomCount: 2 },
  ]);
  expect(countsOf(await listCollections(deps, kept.auth))).toEqual([
    { name: "Company", peopleWithAccess: null, roomCount: null },
    { name: "Sales playbook", peopleWithAccess: null, roomCount: null },
  ]);
  expect(countsOf(await listCollections(deps, other.auth))).toEqual([
    { name: "Company", peopleWithAccess: 0, roomCount: 0 },
    { name: "Sales playbook", peopleWithAccess: 1, roomCount: 1 },
  ]);
});
