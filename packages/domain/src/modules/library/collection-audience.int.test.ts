import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { ATLAS } from "../../testing/runs.ts";
import { createAgent, editAgent } from "../agents/index.ts";
import { removeMember } from "../identity/index.ts";
import { addRoomAgent, addRoomMember, findMembership, findRoomAgentStatus, listRooms } from "../rooms/index.ts";
import { createCollection } from "./create-collection.ts";
import { entryAccess, findMissingCollections } from "./entry-requirement.ts";
import { getCollection } from "./get-collection.ts";
import { grantAccess } from "./grant-access.ts";
import { listCollections } from "./list-collections.ts";
import { listGrants } from "./list-grants.ts";
import { removeCollection } from "./remove-collection.ts";
import { renameCollection } from "./rename-collection.ts";
import { revokeAccess } from "./revoke-access.ts";
import { countOutsideRoomSlices, readRoomSearchScope, searchRoomLibrary } from "./search-room-library.ts";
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
    "Company",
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
  expect((await listCollections(deps, foreign)).collections.map((collection) => collection.name)).toEqual(["Company"]);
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

// fails if: editing with open knowledge suspends an agent, revoking an open grant suspends a reader, or return wrongly needs an open grant
it("open knowledge follows an edit and only the restricted grant is needed to return a suspended agent", async () => {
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
  const agent = await createAgent(deps, owner, { ...ATLAS, collectionIds: [] });
  if (!open.ok || !restricted.ok || !agent.ok) throw new Error("Knowledge setup failed");
  expect(
    (await addRoomAgent(deps, owner, { roomId: room.id, agentId: agent.value.id, eventId: randomUUID() })).ok,
  ).toBe(true);

  expect((await editAgent(deps, owner, agent.value.id, { ...ATLAS, collectionIds: [open.value.id] })).ok).toBe(true);
  expect(await findRoomAgentStatus(deps.db, owner, room.id, agent.value.id)).toBe("active");
  expect(await listGrants(deps, owner, open.value.id)).toEqual({ ok: true, value: [] });
  expect(
    (await grantAccess(deps, owner, { collectionId: open.value.id, userId: member.userId, role: "maintainer" })).ok,
  ).toBe(true);
  expect(await revokeAccess(deps, owner, { collectionId: open.value.id, userId: member.userId })).toEqual({
    ok: true,
    value: { revoked: true, suspended: 0 },
  });
  expect(await deps.db.transaction((tx) => findMembership(tx, member, room.id, member.userId))).toMatchObject({
    status: "active",
  });
  expect(await getCollection(deps, member, open.value.id)).toMatchObject({ ok: true, value: { canManage: false } });
  expect(await findRoomAgentStatus(deps.db, owner, room.id, agent.value.id)).toBe("active");
  expect(
    (await editAgent(deps, owner, agent.value.id, { ...ATLAS, collectionIds: [open.value.id, restricted.value.id] }))
      .ok,
  ).toBe(true);
  expect(await findRoomAgentStatus(deps.db, owner, room.id, agent.value.id)).toBe("suspended");
  expect(await grantAccess(deps, owner, { collectionId: restricted.value.id, userId: member.userId })).toMatchObject({
    ok: true,
    value: { granted: true },
  });
  expect(await findRoomAgentStatus(deps.db, owner, room.id, agent.value.id)).toBe("active");
  expect(await listGrants(deps, owner, open.value.id)).toEqual({ ok: true, value: [] });
});

// fails if: an open Collection widens search or citations to restricted content from the same source
it("a member without grants searches and cites only the agent's open knowledge", async () => {
  const deps = makeTestDeps();
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  const { auth: member } = await personIn(deps, owner.workspaceId, grace, "member");
  const [room] = await listRooms(deps, owner);
  if (!room) throw new Error("Missing default Room");
  expect(
    (await addRoomMember(deps, owner, { roomId: room.id, userId: member.userId, eventId: randomUUID() }, entryAccess))
      .ok,
  ).toBe(true);
  const dataSourceId = deps.libraryIndex.addDataSource(owner.workspaceId, { name: "Knowledge", kind: "notion" });
  for (const id of ["public", "secret"]) {
    deps.libraryIndex.addNode(dataSourceId, { id, title: id, kind: "page" });
    deps.libraryIndex.addDocument(dataSourceId, { documentId: id, title: id, text: "Friday", parents: [id] });
  }
  const open = await createCollection(deps, owner, {
    name: "People policies",
    audience: "open",
    items: [{ dataSourceId, nodeId: "public" }],
  });
  const restricted = await createCollection(deps, owner, {
    name: "Payroll",
    items: [{ dataSourceId, nodeId: "secret" }],
  });
  if (!open.ok || !restricted.ok) throw new Error("Knowledge setup failed");
  const agent = await createAgent(deps, owner, { ...ATLAS, collectionIds: [open.value.id] });
  if (!agent.ok) throw new Error(agent.error.code);
  expect(
    (await addRoomAgent(deps, owner, { roomId: room.id, agentId: agent.value.id, eventId: randomUUID() })).ok,
  ).toBe(true);
  const scope = await readRoomSearchScope(deps, member, { roomId: room.id, agentId: agent.value.id, agentToolIds: [] });
  if (!scope) throw new Error("Missing search scope");
  const searched = await searchRoomLibrary(deps, member, { query: "Friday", topK: 8, scope });
  expect(searched).toMatchObject({ kind: "found", hits: [{ title: "public" }] });
  expect(searched.kind === "found" ? searched.hits.length : 0).toBe(1);
  expect(
    await deps.db.transaction((tx) =>
      countOutsideRoomSlices(tx, member, room.id, agent.value.id, [{ dataSourceId, parents: ["public"] }]),
    ),
  ).toBe(0);
  expect(
    await deps.db.transaction((tx) =>
      countOutsideRoomSlices(tx, member, room.id, agent.value.id, [{ dataSourceId, parents: ["secret"] }]),
    ),
  ).toBe(1);
});
