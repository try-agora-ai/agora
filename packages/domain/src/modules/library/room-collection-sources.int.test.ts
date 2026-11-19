import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { agentKnows, connectedSources } from "../../testing/library.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { ATLAS } from "../../testing/runs.ts";
import { createAgent } from "../agents/index.ts";
import { addRoomAgent, createRoom } from "../rooms/index.ts";
import { createCollection } from "./create-collection.ts";
import { listRoomCollections } from "./list-room-collections.ts";
import { setCollectionItems } from "./set-collection-items.ts";
import { uploadCollectionFile } from "./upload-collection-file.ts";

// #285: the Room's Knowledge says where the items of each Collection come from.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

type Item = { dataSourceId: string; nodeId?: string };

async function collection(deps: TestDeps, owner: AuthContext, name: string, items: Item[]) {
  const created = await createCollection(deps, owner, { name, items });
  if (!created.ok) throw new Error(created.error.code);
  return created.value.id;
}

/** Ada's Room Launch, whose agent knows Product docs (ADR-0082), and Sales playbook and Board materials it does not. */
async function scenario(deps: TestDeps, account = ada, workspace = "Acme") {
  const owner = (await ownerOfNewWorkspace(deps, account, workspace)).auth;
  const { notion, drive, files } = await connectedSources(deps, owner);
  deps.libraryIndex.addNode(drive, { id: "folder-specs", title: "Product specs", kind: "folder" });
  deps.libraryIndex.addNode(notion, { id: "page-roadmap", title: "Roadmap", kind: "notion_page" });
  const room = await createRoom(deps, owner, { name: "Launch" });
  if (!room.ok) throw new Error(room.error.code);
  const docs = await collection(deps, owner, "Product docs", [
    { dataSourceId: files },
    { dataSourceId: drive, nodeId: "folder-specs" },
    { dataSourceId: notion },
  ]);
  const agent = await createAgent(deps, owner, { ...ATLAS, collectionIds: [docs] });
  if (!agent.ok) throw new Error(agent.error.code);
  const added = await addRoomAgent(deps, owner, {
    roomId: room.value.id,
    eventId: randomUUID(),
    agentId: agent.value.id,
  });
  if (!added.ok) throw new Error(added.error.code);
  await collection(deps, owner, "Sales playbook", [
    { dataSourceId: drive, nodeId: "folder-specs" },
    { dataSourceId: files },
  ]);
  // An item taken out of a Collection says nothing of where it comes from any more.
  const board = await collection(deps, owner, "Board materials", [{ dataSourceId: notion, nodeId: "page-roadmap" }]);
  const changed = await setCollectionItems(deps, owner, board, [{ dataSourceId: drive }]);
  if (!changed.ok) throw new Error(changed.error.code);
  return { owner, roomId: room.value.id, agentId: agent.value.id };
}

// fails if: the panel leaves out where the items of a Collection come from, or says it in an order that changes
it("the Room's Collections say the kinds of Connection their items come from, Notion, Google Drive and Files", async () => {
  const deps = makeTestDeps();
  const { owner, roomId } = await scenario(deps);
  // Another workspace with Collections of its own changes nothing here.
  await scenario(deps, linus, "Globex");

  const listed = await listRoomCollections(deps, owner, roomId);

  expect(listed.ok && listed.value.map(({ name, connectionKinds }) => ({ name, connectionKinds }))).toEqual([
    { name: "Product docs", connectionKinds: ["notion", "google_drive", "files"] },
  ]);
});

// fails if: a Collection with only files of its own folder says nothing of where they come from
it("a Collection whose items are files of its own folder comes from Collection files", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId } = await scenario(deps);
  const board = await collection(deps, owner, "People", []);
  const sent = await uploadCollectionFile(deps, owner, board, {
    name: "Notes.md",
    content: new TextEncoder().encode("#"),
  });
  if (!sent.ok) throw new Error(sent.error.code);

  await agentKnows(deps, owner, agentId, [board]);

  const listed = await listRoomCollections(deps, owner, roomId);

  expect(listed.ok && listed.value.find((one) => one.name === "People")).toMatchObject({
    connectionKinds: ["collection_folder"],
  });
});
