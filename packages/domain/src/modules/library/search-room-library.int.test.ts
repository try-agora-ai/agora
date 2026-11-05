import { randomUUID } from "node:crypto";
import type pg from "pg";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { collectionInRoom, connectedCollectionInRoom } from "../../testing/library.ts";
import { startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { memberOfRoom } from "../../testing/runs.ts";
import { testWorker } from "../../testing/worker.ts";
import { createRoom, listRooms, removeRoomMember } from "../rooms/index.ts";
import { changeWorkspaceRole } from "./change-workspace-role.ts";
import { createCollection } from "./create-collection.ts";
import { grantAccess } from "./grant-access.ts";
import { linkCollection } from "./link-collection.ts";
import { type RoomSearchScope, readRoomSearchScope, searchRoomLibrary } from "./search-room-library.ts";
import { unlinkCollection } from "./unlink-collection.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };

/** Ada's workspace: its default Room, General, and the Room Launch, both with Ada as admin. */
async function twoRooms(deps: TestDeps) {
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  const [general] = await listRooms(deps, owner);
  if (!general) throw new Error("the workspace has no default Room");
  const launch = await createRoom(deps, owner, { name: "Launch" });
  if (!launch.ok) throw new Error(launch.error.code);
  return { owner, generalId: general.id, launchId: launch.value.id };
}

const titlesOf = (searched: Awaited<ReturnType<typeof searchRoomLibrary>>) =>
  searched.kind === "found" ? searched.hits.map((hit) => hit.title) : searched.kind;

/**
 * #755: these Rooms' Collections are an admin's links, which every agent of the Room searches until K6: any agent,
 * even one that brought nothing, reads them.
 */
const ANY_AGENT = "0199e5c2-7f3a-7b4c-8d5e-6f708192a4f9";

/** The Room's scope as a run of `ANY_AGENT` reads it, without Tools. */
async function scopeOf(deps: TestDeps, auth: AuthContext, roomId: string) {
  const scope = await readRoomSearchScope(deps, auth, { roomId, agentId: ANY_AGENT, agentToolIds: [] });
  if (scope === undefined) throw new Error("the Room has no scope");
  return scope;
}

const search = async (deps: TestDeps, auth: AuthContext, roomId: string, query: string) =>
  searchRoomLibrary(deps, auth, { query, topK: 8, scope: await scopeOf(deps, auth, roomId) });

// fails if: the search of a Room reaches a Collection linked only to another Room, or the Core gets a filter wider
// than the Room's Collections
it("a Room's search finds only what its own Collections hold, and the Core gets only their filter", async () => {
  const deps = makeTestDeps();
  const { owner, generalId, launchId } = await twoRooms(deps);
  const general = await collectionInRoom(deps, owner, generalId, {
    name: "Handbook",
    source: { name: "Acme Notion", kind: "notion" },
    documents: [{ documentId: "page-holidays", title: "Holidays", text: "The office closes on Friday." }],
  });
  await collectionInRoom(deps, owner, launchId, {
    name: "Launch",
    source: { name: "Acme Drive", kind: "google_drive" },
    documents: [{ documentId: "doc-launch", title: "Launch plan", text: "We ship on Friday." }],
  });

  expect(titlesOf(await search(deps, owner, generalId, "what happens on Friday"))).toEqual(["Holidays"]);
  expect(deps.libraryIndex.searches.map((searched) => searched.slices)).toEqual([
    [{ dataSourceId: general.dataSourceId }],
  ]);
});

// fails if: a Collection of chosen pages lets the search see the rest of their data source
it("a Collection of chosen pages lets the search see only what descends from them", async () => {
  const deps = makeTestDeps();
  const { owner, launchId } = await twoRooms(deps);
  const dataSourceId = deps.libraryIndex.addDataSource(owner.workspaceId, { name: "Acme Notion", kind: "notion" });
  deps.libraryIndex.addNode(dataSourceId, { id: "page-launch", title: "Launch", kind: "notion_page" });
  deps.libraryIndex.addDocument(dataSourceId, {
    documentId: "page-launch-plan",
    title: "Launch plan",
    text: "We ship on Friday.",
    parents: ["page-launch-plan", "page-launch"],
  });
  deps.libraryIndex.addDocument(dataSourceId, {
    documentId: "page-salaries",
    title: "Salaries",
    text: "Salaries are paid on Friday.",
  });
  const created = await createCollection(deps, owner, {
    name: "Launch",
    items: [{ dataSourceId, nodeId: "page-launch" }],
  });
  if (!created.ok) throw new Error(created.error.code);
  const linked = await linkCollection(deps, owner, {
    roomId: launchId,
    eventId: randomUUID(),
    collectionId: created.value.id,
  });
  if (!linked.ok) throw new Error(linked.error.code);

  expect(titlesOf(await search(deps, owner, launchId, "Friday"))).toEqual(["Launch plan"]);
  expect(deps.libraryIndex.searches.map((searched) => searched.slices)).toEqual([
    [{ dataSourceId, nodeIds: ["page-launch"] }],
  ]);
});

// fails if: a Room with no Collection asks the Core anyway, which would need a filter it does not have
it("a Room without a Collection has no content, and the Core is not asked", async () => {
  const deps = makeTestDeps();
  const { owner, launchId } = await twoRooms(deps);

  expect(await search(deps, owner, launchId, "Friday")).toEqual({ kind: "no_collection" });
  expect(deps.libraryIndex.searches).toEqual([]);
});

// fails if: a Collection unlinked from the Room still feeds its search
it("a Collection unlinked from the Room is no longer searched", async () => {
  const deps = makeTestDeps();
  const { owner, launchId } = await twoRooms(deps);
  const { collectionId } = await collectionInRoom(deps, owner, launchId, {
    name: "Launch",
    source: { name: "Acme Drive", kind: "google_drive" },
    documents: [{ documentId: "doc-launch", title: "Launch plan", text: "We ship on Friday." }],
  });
  expect(titlesOf(await search(deps, owner, launchId, "Friday"))).toEqual(["Launch plan"]);

  const unlinked = await unlinkCollection(deps, owner, { roomId: launchId, eventId: randomUUID(), collectionId });
  if (!unlinked.ok) throw new Error(unlinked.error.code);

  expect(await search(deps, owner, launchId, "Friday")).toEqual({ kind: "no_collection" });
  expect(deps.libraryIndex.searches).toHaveLength(1);
});

// fails if: a search from another workspace reaches the Collections of this one's Room
it("a person of another workspace finds nothing through this workspace's Room", async () => {
  const deps = makeTestDeps();
  const { owner, launchId } = await twoRooms(deps);
  await collectionInRoom(deps, owner, launchId, {
    name: "Launch",
    source: { name: "Acme Drive", kind: "google_drive" },
    documents: [{ documentId: "doc-launch", title: "Launch plan", text: "We ship on Friday." }],
  });
  const { auth: outsider } = await ownerOfNewWorkspace(deps, bob, "Globex");

  // #755: the search goes only through a scope, and another workspace's person reads none of this Room.
  expect(await readRoomSearchScope(deps, outsider, { roomId: launchId, agentId: ANY_AGENT, agentToolIds: [] })).toBe(
    undefined,
  );
  expect(deps.libraryIndex.searches).toEqual([]);
});

// fails if: the cut by time is applied after the search, or not sent to the Core, so the older of two documents with
// the same text is found by a search that asked only for recent ones (#319)
it("between two documents with the same text, a search cut by time finds only the one edited after the cut", async () => {
  const deps = makeTestDeps();
  const { owner, launchId } = await twoRooms(deps);
  await collectionInRoom(deps, owner, launchId, {
    name: "Launch",
    source: { name: "Acme Notion", kind: "notion" },
    documents: [
      {
        documentId: "page-old",
        title: "Launch plan, March",
        text: "We ship on Friday.",
        updatedAt: new Date("2026-09-01T10:00:00.000Z"),
      },
      {
        documentId: "page-new",
        title: "Launch plan, October",
        text: "We ship on Friday.",
        updatedAt: new Date("2026-10-20T10:00:00.000Z"),
      },
    ],
  });
  const cut = new Date("2026-10-16T10:00:00.000Z");

  const searched = await searchRoomLibrary(deps, owner, {
    scope: await scopeOf(deps, owner, launchId),
    query: "ship",
    topK: 8,
    updatedAfter: cut,
  });

  expect(titlesOf(searched)).toEqual(["Launch plan, October"]);
  expect(deps.libraryIndex.searches.map((search) => search.updatedAfter)).toEqual([cut]);
});

// fails if: a hit does not say when its document changed nor where it is: its Connection and its ancestors (#319)
it("each hit says when its document changed, its Connection and the titles of its ancestors", async () => {
  const deps = makeTestDeps();
  const { owner, launchId } = await twoRooms(deps);
  const { notion, drive } = await connectedCollectionInRoom(deps, owner, launchId);
  deps.libraryIndex.addNode(notion, { id: "page-product", title: "Product", kind: "notion_page" });
  deps.libraryIndex.addDocument(notion, {
    documentId: "page-launch",
    title: "Launch plan",
    text: "We ship on Friday.",
    parents: ["page-launch", "page-product"],
    updatedAt: new Date("2026-10-20T10:00:00.000Z"),
  });
  deps.libraryIndex.addDocument(drive, { documentId: "doc-budget", title: "Budget", text: "Paid on Friday." });

  const searched = await search(deps, owner, launchId, "Friday");

  expect(
    searched.kind === "found" &&
      searched.hits
        .map((hit) => ({ title: hit.title, updatedAt: hit.updatedAt, connection: hit.connection, path: hit.path }))
        .sort((a, b) => a.title.localeCompare(b.title)),
  ).toEqual([
    {
      title: "Budget",
      updatedAt: new Date("2026-10-01T09:00:00.000Z"),
      connection: "Google Drive (agora-admin@acme.test)",
      path: [],
    },
    {
      title: "Launch plan",
      updatedAt: new Date("2026-10-20T10:00:00.000Z"),
      connection: "Notion (Product wiki)",
      path: ["Product"],
    },
  ]);
});

/**
 * Runs `race` while a test connection holds the table of the Collections' items locked against any read: a read of
 * the Room's search scope that reaches it waits there, after it read the permissions' version. `race` returns the
 * pending read wrapped, not awaited: the read waits for the lock this lets go only after `race` returns.
 */
async function holdingCollectionItems<T>(race: () => Promise<T>): Promise<T> {
  const holder = await testWorker().db.$client.connect();
  try {
    await holder.query("begin");
    await holder.query("lock table collection_item in access exclusive mode");
    try {
      return await race();
    } finally {
      await holder.query("rollback");
    }
  } finally {
    holder.release();
  }
}

// fails if: the Room's search scope is not read in one snapshot (`repeatable read`), so a link or an unlink that
// commits between the read of the permissions' version and the read of the Collections gives the old version with
// the new Collections, and a run whose generation has the old version searches what it was never given
it.each([
  { change: "link", linkedAfter: ["Launch", "Handbook"] },
  { change: "unlink", linkedAfter: [] },
])(
  "a $change committed between the reads of a Room's search scope gives the old version with the old Collections",
  async ({ change, linkedAfter }) => {
    const deps = makeTestDeps();
    const { owner, launchId } = await twoRooms(deps);
    const launch = await collectionInRoom(deps, owner, launchId, {
      name: "Launch",
      source: { name: "Acme Drive", kind: "google_drive" },
      documents: [{ documentId: "doc-launch", title: "Launch plan", text: "We ship on Friday." }],
    });
    const dataSourceId = deps.libraryIndex.addDataSource(owner.workspaceId, { name: "Acme Notion", kind: "notion" });
    const handbook = await createCollection(deps, owner, { name: "Handbook", items: [{ dataSourceId }] });
    if (!handbook.ok) throw new Error(handbook.error.code);
    const names = new Map([
      [launch.collectionId, "Launch"],
      [handbook.value.id, "Handbook"],
    ]);
    const collectionsOf = (scope: RoomSearchScope | undefined) =>
      scope?.items.map((item) => names.get(item.collectionId)).sort();

    const reading = await holdingCollectionItems(async () => {
      const started = await startAndWait(1, () =>
        readRoomSearchScope(deps, owner, { roomId: launchId, agentId: ANY_AGENT, agentToolIds: [] }),
      );
      const changed =
        change === "link"
          ? await linkCollection(deps, owner, {
              roomId: launchId,
              eventId: randomUUID(),
              collectionId: handbook.value.id,
            })
          : await unlinkCollection(deps, owner, {
              roomId: launchId,
              eventId: randomUUID(),
              collectionId: launch.collectionId,
            });
      if (!changed.ok) throw new Error(changed.error.code);
      return started;
    });
    const read = await reading.pending;

    expect({ version: read?.permissionsVersion, collections: collectionsOf(read) }).toEqual({
      version: 1,
      collections: ["Launch"],
    });
    const after = await readRoomSearchScope(deps, owner, { roomId: launchId, agentId: ANY_AGENT, agentToolIds: [] });
    expect({ version: after?.permissionsVersion, collections: collectionsOf(after) }).toEqual({
      version: 2,
      collections: [...linkedAfter].sort(),
    });
  },
);

// fails if: a same-workspace person with no membership gets the scope, or a stale Owner session grants access.
it("a Room scope uses the current workspace role for someone outside the Room", async () => {
  const deps = makeTestDeps();
  const { owner, launchId } = await twoRooms(deps);
  const { auth: other } = await personIn(deps, owner.workspaceId, bob, "member");
  const input = { roomId: launchId, agentId: ANY_AGENT, agentToolIds: [] };
  expect(await readRoomSearchScope(deps, other, input)).toBe(undefined);
  expect((await changeWorkspaceRole(deps, owner, { userId: other.userId, role: "owner" })).ok).toBe(true);
  const staleOwner = { ...other, role: "owner" as const };
  expect(await readRoomSearchScope(deps, staleOwner, input)).toMatchObject({ permissionsVersion: 0 });
  expect((await changeWorkspaceRole(deps, owner, { userId: other.userId, role: "member" })).ok).toBe(true);
  expect(await readRoomSearchScope(deps, staleOwner, input)).toBe(undefined);
});

// fails if: current authorization is read outside the snapshot of the version and the Collections, or omitted.
it("requester authorization and search scope share the snapshot across a removal and unlink", async () => {
  const deps = makeTestDeps();
  const { owner, launchId } = await twoRooms(deps);
  const member = await memberOfRoom(deps, owner, launchId, bob);
  const dataSourceId = deps.libraryIndex.addDataSource(owner.workspaceId, { name: "Handbook", kind: "notion" });
  const collection = await createCollection(deps, owner, { name: "Handbook", items: [{ dataSourceId }] });
  if (!collection.ok) throw new Error(collection.error.code);
  expect((await grantAccess(deps, owner, { collectionId: collection.value.id, userId: member.userId })).ok).toBe(true);
  expect(
    (await linkCollection(deps, owner, { roomId: launchId, collectionId: collection.value.id, eventId: randomUUID() }))
      .ok,
  ).toBe(true);
  const reader = makeTestDeps();
  const reached = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let paused = false;
  // Only delay delivery of a real PostgreSQL result. The other pool can commit while the reader keeps its snapshot.
  const barrier = <T extends pg.Pool["query"] | pg.PoolClient["query"]>(query: T): T =>
    new Proxy(query, {
      apply(target, client, args) {
        const result = Reflect.apply(target, client, args);
        const sql = typeof args[0] === "string" ? args[0] : args[0]?.text;
        if (result instanceof Promise && sql?.startsWith("select ") && sql.includes('from "room"') && !paused) {
          paused = true;
          return result.then(async (rows) => {
            reached.resolve();
            await resume.promise;
            return rows;
          });
        }
        return result;
      },
    });
  reader.db.$client.on("connect", (client) => {
    client.query = barrier(client.query);
  });
  const input = { roomId: launchId, agentId: ANY_AGENT, agentToolIds: [] };
  const reading = readRoomSearchScope(reader, member, input);
  try {
    await reached.promise;
    expect(
      (await removeRoomMember(deps, owner, { roomId: launchId, userId: member.userId, eventId: randomUUID() })).ok,
    ).toBe(true);
    expect(
      (
        await unlinkCollection(deps, owner, {
          roomId: launchId,
          collectionId: collection.value.id,
          eventId: randomUUID(),
        })
      ).ok,
    ).toBe(true);
  } finally {
    resume.resolve();
    await reading;
  }
  expect(await reading).toMatchObject({
    permissionsVersion: 1,
    items: [{ collectionId: collection.value.id, dataSourceId }],
  });
  expect(await readRoomSearchScope(reader, member, input)).toBe(undefined);
});
