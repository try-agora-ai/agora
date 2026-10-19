import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { collectionInRoom } from "../../testing/library.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { createRoom, listRooms } from "../rooms/index.ts";
import { createCollection } from "./create-collection.ts";
import { linkCollection } from "./link-collection.ts";
import { searchRoomLibrary } from "./search-room-library.ts";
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

const search = (deps: TestDeps, auth: AuthContext, roomId: string, query: string) =>
  searchRoomLibrary(deps, auth, { roomId, query, topK: 8 });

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

  expect(await search(deps, outsider, launchId, "Friday")).toEqual({ kind: "no_collection" });
  expect(deps.libraryIndex.searches).toEqual([]);
});
