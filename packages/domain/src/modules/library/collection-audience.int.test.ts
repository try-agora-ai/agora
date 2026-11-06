import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { ATLAS } from "../../testing/runs.ts";
import { createAgent } from "../agents/index.ts";
import { removeMember } from "../identity/index.ts";
import { addRoomAgent, addRoomMember, listRooms } from "../rooms/index.ts";
import { createCollection } from "./create-collection.ts";
import { entryAccess, findMissingCollections } from "./entry-requirement.ts";
import { getCollection } from "./get-collection.ts";
import { grantAccess } from "./grant-access.ts";
import { listCollections } from "./list-collections.ts";
import { listGrants } from "./list-grants.ts";
import { removeCollection } from "./remove-collection.ts";
import { renameCollection } from "./rename-collection.ts";
import { revokeAccess } from "./revoke-access.ts";
import { setCollectionItems } from "./set-collection-items.ts";

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };

// fails if: open Collections require individual grants, restricted Collections open by default, or audience crosses workspaces
it("a member reads an open Collection without a grant while restricted and foreign Collections stay hidden", async () => {
  const deps = makeTestDeps();
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  const { auth: member } = await personIn(deps, owner.workspaceId, grace, "member");
  const { auth: foreign } = await ownerOfNewWorkspace(deps, bob);
  const open = await createCollection(deps, owner, {
    name: "People policies",
    description: "Policies for everyone",
    audience: "open",
    items: [],
  });
  const restricted = await createCollection(deps, owner, { name: "Payroll", items: [] });
  if (!open.ok || !restricted.ok) throw new Error("Collection creation failed");

  expect((await listCollections(deps, member)).collections.map((collection) => collection.name)).toEqual([
    "People policies",
  ]);
  expect(await getCollection(deps, member, open.value.id)).toMatchObject({
    ok: true,
    value: { name: "People policies", description: "Policies for everyone", audience: "open", canManage: false },
  });
  expect(await getCollection(deps, member, restricted.value.id)).toEqual({
    ok: false,
    error: { code: "collection_not_found" },
  });
  expect(await getCollection(deps, foreign, open.value.id)).toEqual({
    ok: false,
    error: { code: "collection_not_found" },
  });
  expect((await listCollections(deps, foreign)).collections).toEqual([]);
  expect((await removeMember(deps, owner, { userId: member.userId }, async () => undefined)).ok).toBe(true);
  expect(await getCollection(deps, member, open.value.id)).toEqual({
    ok: false,
    error: { code: "collection_not_found" },
  });
  expect((await listCollections(deps, member)).collections).toEqual([]);
});

// fails if: a maintainer cannot manage their Collection, can manage another, or keeps management after revocation
it("a maintainer edits only their Collection and manages its access without managing the Library", async () => {
  const deps = makeTestDeps();
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  const { auth: maintainer } = await personIn(deps, owner.workspaceId, grace, "member");
  const { auth: reader } = await personIn(deps, owner.workspaceId, bob, "member");
  const created = await createCollection(deps, owner, { name: "People", items: [] });
  const other = await createCollection(deps, owner, { name: "Payroll", items: [] });
  if (!created.ok || !other.ok) throw new Error("Collection creation failed");
  const collectionId = created.value.id;
  expect((await grantAccess(deps, owner, { collectionId, userId: maintainer.userId, role: "maintainer" })).ok).toBe(
    true,
  );
  expect(await getCollection(deps, maintainer, collectionId)).toMatchObject({
    ok: true,
    value: { canManage: true, canManageContent: false },
  });
  expect(await renameCollection(deps, maintainer, collectionId, "People policies", "Policies for everyone")).toEqual({
    ok: true,
    value: { renamed: true },
  });
  expect(await getCollection(deps, owner, collectionId)).toMatchObject({
    ok: true,
    value: { name: "People policies", description: "Policies for everyone" },
  });
  expect((await grantAccess(deps, maintainer, { collectionId, userId: reader.userId })).ok).toBe(true);
  expect((await listGrants(deps, maintainer, collectionId)).ok).toBe(true);
  expect(await renameCollection(deps, reader, collectionId, "Changed")).toEqual({
    ok: false,
    error: { code: "forbidden" },
  });
  expect((await revokeAccess(deps, maintainer, { collectionId, userId: reader.userId })).ok).toBe(true);
  expect(await getCollection(deps, reader, collectionId)).toEqual({
    ok: false,
    error: { code: "collection_not_found" },
  });
  expect(await renameCollection(deps, maintainer, other.value.id, "Changed")).toEqual({
    ok: false,
    error: { code: "collection_not_found" },
  });
  expect(await setCollectionItems(deps, maintainer, collectionId, [])).toEqual({
    ok: false,
    error: { code: "forbidden" },
  });
  expect(await removeCollection(deps, maintainer, collectionId)).toEqual({ ok: false, error: { code: "forbidden" } });
  expect((await createCollection(deps, maintainer, { name: "New", items: [] })).ok).toBe(false);
  expect((await revokeAccess(deps, owner, { collectionId, userId: maintainer.userId })).ok).toBe(true);
  expect(await renameCollection(deps, maintainer, collectionId, "Changed")).toEqual({
    ok: false,
    error: { code: "collection_not_found" },
  });
});

// fails if: an agent with open knowledge still requires individual grants from every Room member
it("open knowledge enters a Room without grants but restricted knowledge still refuses the agent", async () => {
  const deps = makeTestDeps();
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  const { auth: member } = await personIn(deps, owner.workspaceId, grace, "member");
  const [room] = await listRooms(deps, owner);
  if (!room) throw new Error("Missing default Room");
  expect(
    (await addRoomMember(deps, owner, { roomId: room.id, userId: member.userId, eventId: randomUUID() }, entryAccess))
      .ok,
  ).toBe(true);
  const open = await createCollection(deps, owner, { name: "People policies", audience: "open", items: [] });
  const restricted = await createCollection(deps, owner, { name: "Payroll", items: [] });
  if (!open.ok || !restricted.ok) throw new Error("Collection creation failed");
  const publicAgent = await createAgent(deps, owner, { ...ATLAS, name: "Iris", collectionIds: [open.value.id] });
  const privateAgent = await createAgent(deps, owner, {
    ...ATLAS,
    name: "Payroll",
    collectionIds: [restricted.value.id],
  });
  if (!publicAgent.ok || !privateAgent.ok) throw new Error("Agent creation failed");
  expect(
    (await addRoomAgent(deps, owner, { roomId: room.id, agentId: publicAgent.value.id, eventId: randomUUID() })).ok,
  ).toBe(true);
  expect(await deps.db.transaction((tx) => findMissingCollections(tx, member, member.userId, [open.value.id]))).toEqual(
    [],
  );
  const denied = await addRoomAgent(deps, owner, {
    roomId: room.id,
    agentId: privateAgent.value.id,
    eventId: randomUUID(),
  });
  expect(denied).toMatchObject({ ok: false, error: { code: "members_without_access", userIds: [member.userId] } });
});
