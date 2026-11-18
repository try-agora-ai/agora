import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { LibraryIndex } from "../../ports/library-index.ts";
import { makeTestDeps, unreachableDb } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { ATLAS } from "../../testing/runs.ts";
import { createAgent, editAgent } from "../agents/index.ts";
import { removeMember, setWorkspaceRole } from "../identity/index.ts";
import { addRoomAgent, addRoomMember, createRoom } from "../rooms/index.ts";
import { agentCollections } from "./agent-collections.ts";
import { listCollectionPeople } from "./collection-people.ts";
import { createCollection } from "./create-collection.ts";
import { entryAccess } from "./entry-requirement.ts";
import { getCollection } from "./get-collection.ts";
import { grantAccess } from "./grant-access.ts";
import { listMaintainers } from "./grants.repo.ts";
import { listItemRecords } from "./library.repo.ts";
import { linkCollection } from "./link-collection.ts";
import { listCollections } from "./list-collections.ts";
import { listLinkableCollections } from "./list-linkable-collections.ts";
import { missingKnowledgeAccess } from "./missing-knowledge-access.ts";
import { readableCollections } from "./readable-collections.ts";
import { removeCollection } from "./remove-collection.ts";
import { renameCollection } from "./rename-collection.ts";
import { revokeAccess } from "./revoke-access.ts";
import { setCollectionItems } from "./set-collection-items.ts";

// #909: these scenarios assert their chosen Collections; the automatic Company has its own integration proof.
async function listCollectionsWithoutCompany(...args: Parameters<typeof listCollections>) {
  const listed = await listCollections(...args);
  return { ...listed, collections: listed.collections.filter((entry) => entry.name !== "Company") };
}

async function listLinkableCollectionsWithoutCompany(...args: Parameters<typeof listLinkableCollections>) {
  const listed = await listLinkableCollections(...args);
  return listed.ok ? { ...listed, value: listed.value.filter((entry) => entry.name !== "Company") } : listed;
}

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const bob = { subject: "google-bob", email: "bob@acme.test", name: "Bob" };
const zed = { subject: "google-zed", email: "zed@globex.test", name: "Zed" };

// fails if: list/detail omit metadata, mix maintainers across Collections or expose management or reach to a reader
it("Collection lists and details describe each area's own maintainers and the caller's management", async () => {
  const deps = makeTestDeps();
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  const { auth: maintainer } = await personIn(deps, owner.workspaceId, grace, "member");
  const { auth: reader } = await personIn(deps, owner.workspaceId, bob, "member");
  const { auth: foreign } = await ownerOfNewWorkspace(deps, zed);
  const open = await createCollection(deps, owner, {
    name: "People",
    description: "Policies",
    audience: "open",
    items: [],
  });
  const restricted = await createCollection(deps, owner, { name: "Payroll", items: [] });
  const empty = await createCollection(deps, owner, { name: "Empty", items: [] });
  if (!open.ok || !restricted.ok || !empty.ok) throw new Error("Collection creation failed");
  expect(
    (await grantAccess(deps, owner, { collectionId: open.value.id, userId: maintainer.userId, role: "maintainer" })).ok,
  ).toBe(true);
  expect((await grantAccess(deps, owner, { collectionId: open.value.id, userId: reader.userId })).ok).toBe(true);
  expect(
    (await grantAccess(deps, owner, { collectionId: restricted.value.id, userId: reader.userId, role: "maintainer" }))
      .ok,
  ).toBe(true);
  const people = {
    id: open.value.id,
    name: "People",
    description: "Policies",
    audience: "open",
    items: [],
    createdAt: expect.any(Date),
    canManage: true,
    canManageContent: false,
    isCompany: false,
    maintainers: [{ id: maintainer.userId, name: "Grace" }],
  };
  expect(await getCollection(deps, maintainer, open.value.id)).toEqual({ ok: true, value: people });
  expect(await listCollectionsWithoutCompany(deps, maintainer)).toEqual({
    canCreate: false,
    collections: [{ ...people, peopleWithAccess: null, roomCount: null }],
  });
  expect(await listCollectionsWithoutCompany(deps, reader)).toEqual({
    canCreate: false,
    collections: [
      {
        id: restricted.value.id,
        name: "Payroll",
        description: "",
        audience: "restricted",
        items: [],
        createdAt: expect.any(Date),
        canManage: true,
        canManageContent: false,
        isCompany: false,
        maintainers: [{ id: reader.userId, name: "Bob" }],
        peopleWithAccess: null,
        roomCount: null,
      },
      { ...people, canManage: false, peopleWithAccess: null, roomCount: null },
    ],
  });
  expect(await listCollectionsWithoutCompany(deps, owner)).toEqual({
    canCreate: true,
    collections: [
      {
        id: empty.value.id,
        name: "Empty",
        description: "",
        audience: "restricted",
        items: [],
        createdAt: expect.any(Date),
        canManage: true,
        canManageContent: true,
        isCompany: false,
        maintainers: [],
        peopleWithAccess: 0,
        roomCount: 0,
      },
      {
        id: restricted.value.id,
        name: "Payroll",
        description: "",
        audience: "restricted",
        items: [],
        createdAt: expect.any(Date),
        canManage: true,
        canManageContent: true,
        isCompany: false,
        maintainers: [{ id: reader.userId, name: "Bob" }],
        peopleWithAccess: 1,
        roomCount: 0,
      },
      { ...people, canManageContent: true, peopleWithAccess: 2, roomCount: 0 },
    ],
  });
  expect(await listCollectionsWithoutCompany(deps, foreign)).toEqual({ canCreate: true, collections: [] });
  expect((await revokeAccess(deps, owner, { collectionId: open.value.id, userId: maintainer.userId })).ok).toBe(true);
  expect(await getCollection(deps, maintainer, open.value.id)).toEqual({
    ok: true,
    value: { ...people, canManage: false, maintainers: [] },
  });
  expect((await removeMember(deps, owner, { userId: reader.userId }, async () => undefined)).ok).toBe(true);
  expect(await listCollectionsWithoutCompany(deps, reader)).toEqual({ canCreate: false, collections: [] });
  expect(await getCollection(deps, owner, restricted.value.id)).toMatchObject({ ok: true, value: { maintainers: [] } });
});

// fails if: a maintainer cannot choose workspace people, a reader can enumerate them, or another workspace leaks
it("only the Owner and this Collection's maintainer list its current workspace people", async () => {
  const deps = makeTestDeps();
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  const { auth: maintainer } = await personIn(deps, owner.workspaceId, grace, "member");
  const { auth: reader } = await personIn(deps, owner.workspaceId, bob, "member");
  const { auth: foreign } = await ownerOfNewWorkspace(deps, zed);
  const created = await createCollection(deps, owner, { name: "People", audience: "open", items: [] });
  const restricted = await createCollection(deps, owner, { name: "Payroll", items: [] });
  if (!created.ok || !restricted.ok) throw new Error("Collection creation failed");
  const id = created.value.id;
  expect((await grantAccess(deps, owner, { collectionId: id, userId: maintainer.userId, role: "maintainer" })).ok).toBe(
    true,
  );
  const people = [
    {
      userId: owner.userId,
      name: "Ada",
      email: "ada@acme.test",
      role: "owner",
      canCreateAgents: true,
      allowedToCreateAgents: false,
    },
    {
      userId: maintainer.userId,
      name: "Grace",
      email: "grace@acme.test",
      role: "member",
      canCreateAgents: true,
      allowedToCreateAgents: false,
    },
    {
      userId: reader.userId,
      name: "Bob",
      email: "bob@acme.test",
      role: "member",
      canCreateAgents: true,
      allowedToCreateAgents: false,
    },
  ];
  expect(await listCollectionPeople(deps, owner, id)).toEqual({ ok: true, value: people });
  expect(await listCollectionPeople(deps, maintainer, id)).toEqual({ ok: true, value: people });
  expect(await listCollectionPeople(deps, reader, id)).toEqual({ ok: false, error: { code: "forbidden" } });
  for (const [auth, collectionId] of [
    [foreign, id],
    [maintainer, restricted.value.id],
    [owner, randomUUID()],
  ] as const) {
    expect(await listCollectionPeople(deps, auth, collectionId)).toEqual({
      ok: false,
      error: { code: "collection_not_found" },
    });
  }
  expect((await removeMember(deps, owner, { userId: reader.userId }, async () => undefined)).ok).toBe(true);
  expect(await listCollectionPeople(deps, maintainer, id)).toEqual({ ok: true, value: [people[0], people[1]] });
  expect(await listMaintainers(unreachableDb(), owner, [])).toEqual([]);
});

// fails if: a name-only save clears the description, a description-only save is ignored, or repeated saves write again
it("a maintainer changes name and description independently, including clearing and unchanged saves", async () => {
  const deps = makeTestDeps();
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  const { auth: maintainer } = await personIn(deps, owner.workspaceId, grace, "member");
  const created = await createCollection(deps, owner, { name: "People", description: "Policies", items: [] });
  const other = await createCollection(deps, owner, { name: "Payroll", items: [] });
  if (!created.ok || !other.ok) throw new Error("Collection creation failed");
  const id = created.value.id;
  expect((await grantAccess(deps, owner, { collectionId: id, userId: maintainer.userId, role: "maintainer" })).ok).toBe(
    true,
  );
  expect(await renameCollection(deps, maintainer, id, "People")).toEqual({ ok: true, value: { renamed: false } });
  expect(await renameCollection(deps, maintainer, id, "People", "Policies")).toEqual({
    ok: true,
    value: { renamed: false },
  });
  expect(await renameCollection(deps, maintainer, id, "People", "Updated policies")).toEqual({
    ok: true,
    value: { renamed: true },
  });
  expect(await getCollection(deps, owner, id)).toMatchObject({
    ok: true,
    value: { name: "People", description: "Updated policies" },
  });
  expect(await renameCollection(deps, maintainer, id, "People policies")).toEqual({
    ok: true,
    value: { renamed: true },
  });
  expect(await getCollection(deps, owner, id)).toMatchObject({
    ok: true,
    value: { name: "People policies", description: "Updated policies" },
  });
  expect(await renameCollection(deps, maintainer, id, "People policies", "")).toEqual({
    ok: true,
    value: { renamed: true },
  });
  expect(await getCollection(deps, owner, id)).toMatchObject({
    ok: true,
    value: { name: "People policies", description: "" },
  });
  expect(await renameCollection(deps, maintainer, id, "Payroll", "Private")).toEqual({
    ok: false,
    error: { code: "collection_name_taken" },
  });
  expect(await getCollection(deps, owner, id)).toMatchObject({
    ok: true,
    value: { name: "People policies", description: "" },
  });
});

// fails if: a reader or maintainer manages Library content, or invisible/missing/departed callers learn a different error
it("metadata management is local while content and removal stay with the Owner, with invisible Collections hidden", async () => {
  const deps = makeTestDeps();
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  const { auth: member } = await personIn(deps, owner.workspaceId, grace, "member");
  const { auth: foreign } = await ownerOfNewWorkspace(deps, zed);
  const open = await createCollection(deps, owner, { name: "People", audience: "open", items: [] });
  const restricted = await createCollection(deps, owner, { name: "Payroll", items: [] });
  if (!open.ok || !restricted.ok) throw new Error("Collection creation failed");
  const id = open.value.id;
  const forbidden = { ok: false, error: { code: "forbidden" } };
  const hidden = { ok: false, error: { code: "collection_not_found" } };
  expect(await renameCollection(deps, member, id, "Changed")).toEqual(forbidden);
  expect(await setCollectionItems(deps, member, id, [])).toEqual(forbidden);
  expect(await removeCollection(deps, member, id)).toEqual(forbidden);
  expect((await grantAccess(deps, owner, { collectionId: id, userId: member.userId, role: "maintainer" })).ok).toBe(
    true,
  );
  expect(await setCollectionItems(deps, member, id, [])).toEqual(forbidden);
  expect(await removeCollection(deps, member, id)).toEqual(forbidden);
  expect(await setCollectionItems(deps, owner, id, [])).toEqual({ ok: true, value: { items: 0 } });
  for (const [auth, collectionId] of [
    [member, restricted.value.id],
    [foreign, id],
    [owner, randomUUID()],
  ] as const) {
    expect(await renameCollection(deps, auth, collectionId, "Changed")).toEqual(hidden);
    expect(await setCollectionItems(deps, auth, collectionId, [])).toEqual(hidden);
    expect(await removeCollection(deps, auth, collectionId)).toEqual(hidden);
  }
  expect((await removeMember(deps, owner, { userId: member.userId }, async () => undefined)).ok).toBe(true);
  expect(await renameCollection(deps, member, id, "Changed")).toEqual(hidden);
  expect(await setCollectionItems(deps, member, id, [])).toEqual(hidden);
  expect(await removeCollection(deps, member, id)).toEqual(hidden);
  expect(await removeCollection(deps, owner, id)).toEqual({ ok: true, value: undefined });
  expect(await renameCollection(deps, owner, id, "Changed")).toEqual(hidden);
  expect(await setCollectionItems(deps, owner, id, [])).toEqual(hidden);
});

// fails if: an admin needs a grant for open knowledge, is offered private/foreign/already linked knowledge, or links knowledge another member lacks
it("a member admin links open knowledge and is offered only readable Collections outside their Room", async () => {
  const deps = makeTestDeps();
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  const { auth: admin } = await personIn(deps, owner.workspaceId, grace, "member");
  const { auth: member } = await personIn(deps, owner.workspaceId, bob, "member");
  const { auth: foreign } = await ownerOfNewWorkspace(deps, zed);
  expect((await createCollection(deps, foreign, { name: "Foreign", audience: "open", items: [] })).ok).toBe(true);
  const open = await createCollection(deps, owner, {
    name: "People",
    description: "Policies",
    audience: "open",
    items: [],
  });
  const privateCollection = await createCollection(deps, owner, { name: "Payroll", items: [] });
  const room = await createRoom(deps, admin, { name: "People team" });
  if (!open.ok || !privateCollection.ok || !room.ok) throw new Error("Scenario creation failed");
  const roomId = room.value.id;
  expect(
    (await addRoomMember(deps, admin, { roomId, userId: member.userId, eventId: randomUUID() }, entryAccess)).ok,
  ).toBe(true);
  expect(await listLinkableCollectionsWithoutCompany(deps, admin, roomId)).toEqual({
    ok: true,
    value: [
      {
        id: open.value.id,
        name: "People",
        description: "Policies",
        audience: "open",
        createdAt: expect.any(Date),
        isCompany: false,
        connectionKinds: [],
        itemCount: 0,
      },
    ],
  });
  expect((await linkCollection(deps, admin, { roomId, collectionId: open.value.id, eventId: randomUUID() })).ok).toBe(
    true,
  );
  expect(await listLinkableCollectionsWithoutCompany(deps, admin, roomId)).toEqual({ ok: true, value: [] });
  expect(
    await linkCollection(deps, admin, { roomId, collectionId: privateCollection.value.id, eventId: randomUUID() }),
  ).toMatchObject({ ok: false, error: { code: "collection_not_found" } });
  expect((await grantAccess(deps, owner, { collectionId: privateCollection.value.id, userId: admin.userId })).ok).toBe(
    true,
  );
  expect(await listLinkableCollectionsWithoutCompany(deps, admin, roomId)).toEqual({
    ok: true,
    value: [
      {
        id: privateCollection.value.id,
        name: "Payroll",
        description: "",
        audience: "restricted",
        createdAt: expect.any(Date),
        isCompany: false,
        connectionKinds: [],
        itemCount: 0,
      },
    ],
  });
  expect(
    await linkCollection(deps, admin, { roomId, collectionId: privateCollection.value.id, eventId: randomUUID() }),
  ).toMatchObject({ ok: false, error: { code: "members_without_access", userIds: [member.userId] } });
  expect(await listLinkableCollectionsWithoutCompany(deps, member, roomId)).toEqual({
    ok: false,
    error: { code: "not_room_admin" },
  });
  expect(await listLinkableCollectionsWithoutCompany(deps, foreign, roomId)).toEqual({
    ok: false,
    error: { code: "room_not_found" },
  });
  expect(
    await entryAccess.missingForEach(deps.db, owner, roomId, [admin.userId, owner.userId, foreign.userId]),
  ).toEqual(
    new Map([
      [admin.userId, []],
      [owner.userId, []],
      [foreign.userId, [{ collectionId: open.value.id, name: "People" }]],
    ]),
  );
});

// fails if: open knowledge is reported as missing, a private name leaks to a member, or an agent's Collection facts lose audience/status/grants
it("missing knowledge names only readable Collections and agent facts retain open, private and removed states", async () => {
  const deps = makeTestDeps();
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  const { auth: member } = await personIn(deps, owner.workspaceId, grace, "member");
  const { auth: foreign } = await ownerOfNewWorkspace(deps, zed);
  const open = await createCollection(deps, owner, { name: "People", audience: "open", items: [] });
  const privateCollection = await createCollection(deps, owner, { name: "Payroll", items: [] });
  const removed = await createCollection(deps, owner, { name: "Outdated", items: [] });
  const room = await createRoom(deps, owner, { name: "People team" });
  if (!open.ok || !privateCollection.ok || !removed.ok || !room.ok) throw new Error("Scenario creation failed");
  const openId = open.value.id;
  const privateId = privateCollection.value.id;
  const roomId = room.value.id;
  expect((await removeCollection(deps, owner, removed.value.id)).ok).toBe(true);
  expect(
    (await addRoomMember(deps, owner, { roomId, userId: member.userId, eventId: randomUUID() }, entryAccess)).ok,
  ).toBe(true);
  const agent = await createAgent(deps, owner, { ...ATLAS, collectionIds: [openId] });
  if (!agent.ok) throw new Error("Agent creation failed");
  expect((await addRoomAgent(deps, owner, { roomId, agentId: agent.value.id, eventId: randomUUID() })).ok).toBe(true);
  expect((await editAgent(deps, owner, agent.value.id, { ...ATLAS, collectionIds: [openId, privateId] })).ok).toBe(
    true,
  );
  const knowledge = [
    { id: openId, name: "People" },
    { id: privateId, name: "Payroll" },
  ];
  expect(await deps.db.transaction((tx) => missingKnowledgeAccess(tx, owner, roomId, knowledge))).toEqual([
    {
      userId: member.userId,
      name: "Grace",
      collections: [{ id: privateId, name: "Payroll" }],
      hiddenCollectionCount: 0,
    },
  ]);
  expect(await deps.db.transaction((tx) => missingKnowledgeAccess(tx, member, roomId, knowledge))).toEqual([
    { userId: member.userId, name: "Grace", collections: [], hiddenCollectionCount: 1 },
  ]);
  expect(await deps.db.transaction((tx) => readableCollections(tx, member, [openId, privateId]))).toEqual(
    new Set([openId]),
  );
  expect(await deps.db.transaction((tx) => readableCollections(tx, owner, [openId, privateId]))).toEqual(
    new Set([openId, privateId]),
  );
  const expected = new Map([
    [openId, { name: "People", active: true, hasActiveGrant: false, audience: "open" }],
    [privateId, { name: "Payroll", active: true, hasActiveGrant: false, audience: "restricted" }],
    [removed.value.id, { name: "Outdated", active: false, hasActiveGrant: false, audience: "restricted" }],
  ]);
  expect(await agentCollections.collectionFacts(deps.db, member, [openId, privateId, removed.value.id])).toEqual(
    expected,
  );
  expect(
    await deps.db.transaction((tx) =>
      agentCollections.holdCollectionFacts(tx, member, [openId, privateId, removed.value.id]),
    ),
  ).toEqual(expected);
  expect(await agentCollections.collectionFacts(deps.db, foreign, [openId, privateId])).toEqual(new Map());
  expect((await grantAccess(deps, owner, { collectionId: privateId, userId: member.userId })).ok).toBe(true);
  expect(await deps.db.transaction((tx) => missingKnowledgeAccess(tx, member, roomId, knowledge))).toEqual([]);
  expect(await agentCollections.collectionFacts(deps.db, member, [privateId])).toEqual(
    new Map([[privateId, { name: "Payroll", active: true, hasActiveGrant: true, audience: "restricted" }]]),
  );
  expect((await removeMember(deps, owner, { userId: member.userId }, async () => undefined)).ok).toBe(true);
  expect(await deps.db.transaction((tx) => readableCollections(tx, member, [openId, privateId]))).toEqual(new Set());
});

// fails if: populated items disappear from list/detail or batching stops returning an empty entry for an empty Collection
it("open Collection lists and details retain the chosen content, including empty batches", async () => {
  const deps = makeTestDeps();
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  const { auth: member } = await personIn(deps, owner.workspaceId, grace, "member");
  const source = deps.libraryIndex.addDataSource(owner.workspaceId, { name: "Handbook", kind: "notion" });
  const created = await createCollection(deps, owner, {
    name: "People",
    audience: "open",
    items: [{ dataSourceId: source }],
  });
  const empty = await createCollection(deps, owner, { name: "Empty", items: [] });
  if (!created.ok || !empty.ok) throw new Error("Collection creation failed");
  const items = [{ dataSourceId: source, nodeId: null, title: "Handbook", nodeKind: null }];
  expect(await getCollection(deps, member, created.value.id)).toMatchObject({ ok: true, value: { items } });
  expect((await listCollectionsWithoutCompany(deps, member)).collections).toMatchObject([
    { id: created.value.id, items },
  ]);
  expect(await listItemRecords(deps.db, owner, [created.value.id, empty.value.id])).toEqual(
    new Map([
      [created.value.id, items],
      [empty.value.id, []],
    ]),
  );
  expect(await listItemRecords(unreachableDb(), owner, [])).toEqual(new Map());
});

// fails if: an Owner is offered only public/granted knowledge or entry checks discard an individual restricted grant
it("an Owner admin is offered restricted knowledge and a granted member meets the Room's entry requirement", async () => {
  const deps = makeTestDeps();
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  const { auth: member } = await personIn(deps, owner.workspaceId, grace, "member");
  const privateCollection = await createCollection(deps, owner, { name: "Payroll", items: [] });
  const room = await createRoom(deps, owner, { name: "People team" });
  if (!privateCollection.ok || !room.ok) throw new Error("Scenario creation failed");
  const id = privateCollection.value.id;
  expect(await listLinkableCollectionsWithoutCompany(deps, owner, room.value.id)).toEqual({
    ok: true,
    value: [
      {
        id,
        name: "Payroll",
        description: "",
        audience: "restricted",
        createdAt: expect.any(Date),
        isCompany: false,
        connectionKinds: [],
        itemCount: 0,
      },
    ],
  });
  expect(
    (await linkCollection(deps, owner, { roomId: room.value.id, collectionId: id, eventId: randomUUID() })).ok,
  ).toBe(true);
  expect(await entryAccess.missingForEach(deps.db, owner, room.value.id, [member.userId])).toEqual(
    new Map([[member.userId, [{ collectionId: id, name: "Payroll" }]]]),
  );
  expect((await grantAccess(deps, owner, { collectionId: id, userId: member.userId })).ok).toBe(true);
  expect(await entryAccess.missingForEach(deps.db, owner, room.value.id, [member.userId])).toEqual(
    new Map([[member.userId, []]]),
  );
});

// fails if: an Owner demoted while the Core answers keeps content management through a maintainer role
it("content replacement rechecks Library management after the Core answers, even for a maintainer", async () => {
  const deps = makeTestDeps();
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  const { auth: otherOwner } = await personIn(deps, owner.workspaceId, grace, "owner");
  const created = await createCollection(deps, owner, { name: "People", audience: "open", items: [] });
  if (!created.ok) throw new Error("Collection creation failed");
  const id = created.value.id;
  expect((await grantAccess(deps, owner, { collectionId: id, userId: owner.userId, role: "maintainer" })).ok).toBe(
    true,
  );
  const source = deps.libraryIndex.addDataSource(owner.workspaceId, { name: "Handbook", kind: "notion" });
  const index = deps.libraryIndex;
  const answering: LibraryIndex = {
    ensureDataSource: (...args) => index.ensureDataSource(...args),
    listNodes: (...args) => index.listNodes(...args),
    findNodes: (...args) => index.findNodes(...args),
    search: (...args) => index.search(...args),
    async listDataSources(workspaceId) {
      expect(
        (await setWorkspaceRole(deps, otherOwner, { userId: owner.userId, role: "member" }, async () => undefined)).ok,
      ).toBe(true);
      return index.listDataSources(workspaceId);
    },
  };
  expect(await setCollectionItems({ ...deps, libraryIndex: answering }, owner, id, [{ dataSourceId: source }])).toEqual(
    { ok: false, error: { code: "forbidden" } },
  );
  expect(await getCollection(deps, owner, id)).toMatchObject({
    ok: true,
    value: { items: [], canManage: true, canManageContent: false },
  });
});
