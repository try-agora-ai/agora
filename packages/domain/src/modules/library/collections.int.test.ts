import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { holdingWorkspace, startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { testWorker } from "../../testing/worker.ts";
import { listLibraryDataSources, listLibraryNodes } from "./browse-library.ts";
import { createCollection } from "./create-collection.ts";
import { getCollection } from "./get-collection.ts";
import { grantAccess } from "./grant-access.ts";
import { listCollections } from "./list-collections.ts";
import { removeCollection } from "./remove-collection.ts";
import { renameCollection } from "./rename-collection.ts";
import { setCollectionItems } from "./set-collection-items.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

/** An Owner whose workspace has a Notion with a page and a Drive with a folder holding a file. */
async function ownerWithSources(deps: TestDeps) {
  const owner = await ownerOfNewWorkspace(deps, ada);
  const notion = deps.libraryIndex.addDataSource(owner.auth.workspaceId, { name: "Notion", kind: "notion" });
  deps.libraryIndex.addNode(notion, { id: "page-roadmap", title: "Roadmap", kind: "notion_page" });
  const drive = deps.libraryIndex.addDataSource(owner.auth.workspaceId, { name: "Drive", kind: "google_drive" });
  deps.libraryIndex.addNode(drive, { id: "folder-sales", title: "Sales", kind: "folder" });
  deps.libraryIndex.addNode(drive, {
    id: "file-pricing",
    title: "Pricing.pdf",
    kind: "application/pdf",
    parentId: "folder-sales",
  });
  return { owner, notion, drive };
}

async function created(deps: TestDeps, auth: Parameters<typeof createCollection>[1], name: string) {
  const result = await createCollection(deps, auth, { name, items: [] });
  if (!result.ok) throw new Error(result.error.code);
  return result.value.id;
}

// fails if: an item is lost or comes back without the title and type the Core gave when it was chosen
it("an Owner creates a Collection with a page, a folder and a whole data source, and the three come back", async () => {
  const deps = makeTestDeps();
  const { owner, notion, drive } = await ownerWithSources(deps);
  const upload = deps.libraryIndex.addDataSource(owner.auth.workspaceId, { name: "Uploads", kind: "upload" });

  const result = await createCollection(deps, owner.auth, {
    name: "Sales playbook",
    items: [
      { dataSourceId: notion, nodeId: "page-roadmap" },
      { dataSourceId: drive, nodeId: "folder-sales" },
      { dataSourceId: upload },
    ],
  });
  if (!result.ok) throw new Error(result.error.code);

  const read = await getCollection(deps, owner.auth, result.value.id);
  expect(read.ok && { name: read.value.name, items: read.value.items, canManage: read.value.canManage }).toEqual({
    name: "Sales playbook",
    items: [
      {
        dataSourceId: notion,
        nodeId: "page-roadmap",
        title: "Roadmap",
        nodeKind: "notion_page",
        inCollectionFolder: false,
      },
      { dataSourceId: drive, nodeId: "folder-sales", title: "Sales", nodeKind: "folder", inCollectionFolder: false },
      { dataSourceId: upload, nodeId: null, title: "Uploads", nodeKind: null, inCollectionFolder: false },
    ],
    canManage: true,
  });
  const line = deps.logger.lines.find((candidate) => candidate.msg === "collection created");
  expect(line && { items: line.items, collectionId: line.collectionId }).toEqual({
    items: 3,
    collectionId: `collection_${result.value.id}`,
  });
});

// fails if: a node the Core does not know, or a data source of no one or of another workspace, is saved
it("a node the Core does not know, or a data source it does not have in the workspace, is refused with its code", async () => {
  const deps = makeTestDeps();
  const { owner, notion } = await ownerWithSources(deps);
  const globex = await ownerOfNewWorkspace(deps, linus, "Globex");
  const theirs = deps.libraryIndex.addDataSource(globex.auth.workspaceId, { name: "Their Notion", kind: "notion" });

  const unknownNode = await createCollection(deps, owner.auth, {
    name: "Sales",
    items: [
      { dataSourceId: notion, nodeId: "page-roadmap" },
      { dataSourceId: notion, nodeId: "page-nobody-knows" },
    ],
  });
  const otherWorkspace = await createCollection(deps, owner.auth, { name: "Sales", items: [{ dataSourceId: theirs }] });

  expect(unknownNode).toEqual({ ok: false, error: { code: "node_not_found" } });
  expect(otherWorkspace).toEqual({ ok: false, error: { code: "data_source_not_found" } });
  expect((await listCollections(deps, owner.auth)).collections.map((c) => c.name)).toEqual(["Company"]);
});

// fails if: two active Collections share a name in any case, or a removed one keeps holding it
it("a name taken among the active Collections is refused; once that Collection is removed, it is free", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const first = await created(deps, owner.auth, "Sales");
  const other = await created(deps, owner.auth, "Finance");

  expect(await createCollection(deps, owner.auth, { name: "SALES", items: [] })).toEqual({
    ok: false,
    error: { code: "collection_name_taken" },
  });
  expect(await renameCollection(deps, owner.auth, other, "sales")).toEqual({
    ok: false,
    error: { code: "collection_name_taken" },
  });

  expect((await removeCollection(deps, owner.auth, first)).ok).toBe(true);
  const again = await createCollection(deps, owner.auth, { name: "Sales", items: [] });
  expect(again.ok && again.value.name).toBe("Sales");
});

// fails if: two creations with the same name at the same time both succeed
it("two simultaneous creations with the same name leave one Collection", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);

  // The workspace row is held until all five wait on it: they then pass the name check together and meet at the
  // unique index, instead of taking turns by luck of the scheduler.
  const pending = await holdingWorkspace(owner.auth.workspaceId, async () => {
    const started = [];
    for (let n = 1; n <= 5; n++) {
      started.push(await startAndWait(n, () => createCollection(deps, owner.auth, { name: "Sales", items: [] })));
    }
    return started.map((operation) => operation.pending);
  });
  const results = await Promise.all(pending);

  expect(results.filter((result) => result.ok)).toHaveLength(1);
  expect(results.filter((result) => !result.ok).map((result) => !result.ok && result.error.code)).toEqual(
    Array(4).fill("collection_name_taken"),
  );
  expect((await listCollections(deps, owner.auth)).collections.map((c) => c.name)).toEqual(["Company", "Sales"]);
});

// fails if: removing deletes the row, or a removed Collection still shows in a list or opens
it("removing marks the row: the Collection leaves the lists and stays in the database", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");
  const id = await created(deps, owner.auth, "Sales");
  await grantAccess(deps, owner.auth, { collectionId: id, userId: member.auth.userId });

  expect(await removeCollection(deps, owner.auth, id)).toEqual({ ok: true, value: undefined });

  const notFound = { ok: false, error: { code: "collection_not_found" } };
  expect(await getCollection(deps, owner.auth, id)).toEqual(notFound);
  expect(await getCollection(deps, member.auth, id)).toEqual(notFound);
  expect((await listCollections(deps, owner.auth)).collections.map((c) => c.name)).toEqual(["Company"]);
  expect((await listCollections(deps, member.auth)).collections.map((c) => c.name)).toEqual(["Company"]);
  expect(await removeCollection(deps, owner.auth, id)).toEqual(notFound);
  // The storage itself is what this criterion is about: the row is still there, marked.
  const { rows } = await testWorker().db.$client.query(
    "select name, status, removed_at is not null as marked from collection where id = $1",
    [id],
  );
  expect(rows).toEqual([{ name: "Sales", status: "removed", marked: true }]);
});

// fails if: a member creates, renames, changes the items of or removes a Collection
it("a member neither creates nor changes a Collection: forbidden when they see it, not found when they do not", async () => {
  const deps = makeTestDeps();
  const { owner, notion } = await ownerWithSources(deps);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");
  const seen = await created(deps, owner.auth, "Sales");
  const unseen = await created(deps, owner.auth, "Finance");
  await grantAccess(deps, owner.auth, { collectionId: seen, userId: member.auth.userId });

  const forbidden = { ok: false, error: { code: "forbidden" } };
  const notFound = { ok: false, error: { code: "collection_not_found" } };
  expect(await createCollection(deps, member.auth, { name: "Mine", items: [] })).toEqual(forbidden);
  expect(await renameCollection(deps, member.auth, seen, "Renamed")).toEqual(forbidden);
  expect(await setCollectionItems(deps, member.auth, seen, [{ dataSourceId: notion }])).toEqual(forbidden);
  expect(await removeCollection(deps, member.auth, seen)).toEqual(forbidden);
  expect(await renameCollection(deps, member.auth, unseen, "Renamed")).toEqual(notFound);
  expect(await removeCollection(deps, member.auth, unseen)).toEqual(notFound);

  const names = (await listCollections(deps, owner.auth)).collections.map((c) => ({ name: c.name, items: c.items }));
  expect(names).toEqual([
    { name: "Company", items: [] },
    { name: "Finance", items: [] },
    { name: "Sales", items: [] },
  ]);
});

// fails if: the Core is asked about the items before the access is checked, so a member tells a node that exists
// from one that does not by the error
it("a member changing the items is refused before the Core is asked, whether the node exists or not", async () => {
  const deps = makeTestDeps();
  const { owner, drive } = await ownerWithSources(deps);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");
  const seen = await created(deps, owner.auth, "Sales");
  const unseen = await created(deps, owner.auth, "Finance");
  await grantAccess(deps, owner.auth, { collectionId: seen, userId: member.auth.userId });
  const asked: string[] = [];
  const index = deps.libraryIndex;
  const watched = {
    ...deps,
    libraryIndex: {
      listDataSources: (...args: Parameters<typeof index.listDataSources>) => {
        asked.push("listDataSources");
        return index.listDataSources(...args);
      },
      listNodes: (...args: Parameters<typeof index.listNodes>) => {
        asked.push("listNodes");
        return index.listNodes(...args);
      },
      findNodes: (...args: Parameters<typeof index.findNodes>) => {
        asked.push("findNodes");
        return index.findNodes(...args);
      },
      ensureDataSource: (...args: Parameters<typeof index.ensureDataSource>) => {
        asked.push("ensureDataSource");
        return index.ensureDataSource(...args);
      },
      search: (...args: Parameters<typeof index.search>) => {
        asked.push("search");
        return index.search(...args);
      },
      storageUsage: (...args: Parameters<typeof index.storageUsage>) => {
        asked.push("storageUsage");
        return index.storageUsage(...args);
      },
    },
  };
  const existing = [{ dataSourceId: drive, nodeId: "folder-sales" }];
  const unknown = [{ dataSourceId: drive, nodeId: "node-nobody-has" }];

  const outcomes = [
    await setCollectionItems(watched, member.auth, unseen, existing),
    await setCollectionItems(watched, member.auth, unseen, unknown),
    await setCollectionItems(watched, member.auth, seen, existing),
    await setCollectionItems(watched, member.auth, seen, unknown),
  ];

  expect({ codes: outcomes.map((outcome) => !outcome.ok && outcome.error.code), asked }).toEqual({
    codes: ["collection_not_found", "collection_not_found", "forbidden", "forbidden"],
    asked: [],
  });
});

// fails if: the session's role decides instead of the one in the database, so a demoted Owner keeps managing
it("an Owner demoted after signing in no longer creates a Collection with the session of before", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  await personIn(deps, owner.auth.workspaceId, grace, "owner");
  await testWorker().db.$client.query("update workspace_member set role = 'member' where user_id = $1", [
    owner.auth.userId,
  ]);

  expect(await createCollection(deps, owner.auth, { name: "Sales", items: [] })).toEqual({
    ok: false,
    error: { code: "forbidden" },
  });
});

// fails if: changing the items rewrites the ones kept, keeps one taken out, or saves an unknown node
it("changing the items keeps the ones still chosen, marks the ones taken out and adds the new ones", async () => {
  const deps = makeTestDeps();
  const { owner, notion, drive } = await ownerWithSources(deps);
  const result = await createCollection(deps, owner.auth, {
    name: "Sales",
    items: [
      { dataSourceId: notion, nodeId: "page-roadmap" },
      { dataSourceId: drive, nodeId: "folder-sales" },
    ],
  });
  if (!result.ok) throw new Error(result.error.code);
  const id = result.value.id;
  deps.libraryIndex.addNode(notion, { id: "page-pricing", title: "Pricing", kind: "notion_page" });

  const changed = await setCollectionItems(deps, owner.auth, id, [
    { dataSourceId: notion, nodeId: "page-roadmap" },
    { dataSourceId: notion, nodeId: "page-pricing" },
    { dataSourceId: drive, nodeId: "file-pricing" },
  ]);
  const refused = await setCollectionItems(deps, owner.auth, id, [{ dataSourceId: notion, nodeId: "page-gone" }]);

  expect(changed).toEqual({ ok: true, value: { items: 3 } });
  expect(refused).toEqual({ ok: false, error: { code: "node_not_found" } });
  const read = await getCollection(deps, owner.auth, id);
  expect(read.ok && read.value.items.map((item) => item.nodeId)).toEqual([
    "page-pricing",
    "file-pricing",
    "page-roadmap",
  ]);
  const { rows } = await testWorker().db.$client.query(
    "select node_id, status from collection_item where collection_id = $1 and status = 'removed'",
    [id],
  );
  expect(rows).toEqual([{ node_id: "folder-sales", status: "removed" }]);
});

// fails if: another workspace lists, opens, renames, changes, removes or grants access to this one's Collections
it("another workspace neither sees, opens nor changes the Collections of this one", async () => {
  const deps = makeTestDeps();
  const { owner, notion } = await ownerWithSources(deps);
  const globex = await ownerOfNewWorkspace(deps, linus, "Globex");
  const id = await created(deps, owner.auth, "Sales");
  // The same name is free in another workspace.
  expect((await createCollection(deps, globex.auth, { name: "Sales", items: [] })).ok).toBe(true);

  const notFound = { ok: false, error: { code: "collection_not_found" } };
  expect((await listCollections(deps, globex.auth)).collections.map((c) => c.id)).not.toContain(id);
  expect(await getCollection(deps, globex.auth, id)).toEqual(notFound);
  expect(await renameCollection(deps, globex.auth, id, "Taken")).toEqual(notFound);
  expect(await setCollectionItems(deps, globex.auth, id, [])).toEqual(notFound);
  expect(await removeCollection(deps, globex.auth, id)).toEqual(notFound);
  expect(await grantAccess(deps, globex.auth, { collectionId: id, userId: globex.auth.userId })).toEqual(notFound);
  expect(await listLibraryNodes(deps, globex.auth, { dataSourceId: notion })).toEqual({
    ok: false,
    error: { code: "data_source_not_found" },
  });

  const untouched = await getCollection(deps, owner.auth, id);
  expect(untouched.ok && untouched.value.name).toBe("Sales");
});

// fails if: a member browses the data sources, or the tree does not give the children of the node asked for
it("an Owner browses the data sources and the children of a node; a member is refused", async () => {
  const deps = makeTestDeps();
  const { owner, drive } = await ownerWithSources(deps);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");

  const sources = await listLibraryDataSources(deps, owner.auth);
  const roots = await listLibraryNodes(deps, owner.auth, { dataSourceId: drive });
  const children = await listLibraryNodes(deps, owner.auth, { dataSourceId: drive, parentId: "folder-sales" });

  expect(sources.ok && sources.value.map((source) => [source.name, source.kind])).toEqual([
    ["Drive", "google_drive"],
    ["Notion", "notion"],
  ]);
  expect(roots).toEqual({
    ok: true,
    value: { nodes: [{ id: "folder-sales", title: "Sales", kind: "folder", hasChildren: true }], nextCursor: null },
  });
  expect(children.ok && children.value.nodes.map((node) => node.id)).toEqual(["file-pricing"]);
  const forbidden = { ok: false, error: { code: "forbidden" } };
  expect(await listLibraryDataSources(deps, member.auth)).toEqual(forbidden);
  expect(await listLibraryNodes(deps, member.auth, { dataSourceId: drive })).toEqual(forbidden);
});
