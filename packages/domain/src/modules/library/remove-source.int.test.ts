import { randomUUID } from "node:crypto";
import { toPublicId } from "@agora/contracts";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import {
  connectedCollectionInRoom,
  connectedSources,
  roomAgentsForget,
  roomAgentsKnow,
} from "../../testing/library.ts";
import { holdingPerson, startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { ATLAS, roomWithAgent } from "../../testing/runs.ts";
import { testWorker } from "../../testing/worker.ts";
import { createAgent } from "../agents/index.ts";
import { addRoomAgent, createRoom, listRoomEvents } from "../rooms/index.ts";
import { changeRunState, postRunReply, queueRuns } from "../runs/index.ts";
import { createCollection } from "./create-collection.ts";
import { getCollection } from "./get-collection.ts";
import { listCitationStates } from "./list-citation-states.ts";
import { listConnections } from "./list-connections.ts";
import { listLibraryFiles } from "./list-library-files.ts";
import { removeConnection } from "./remove-connection.ts";
import { removeLibraryFile } from "./remove-library-file.ts";
import { readRoomSearchScope, searchRoomLibrary } from "./search-room-library.ts";
import { uploadLibraryFile } from "./upload-library-file.ts";

// #316: an Owner removes a Connection, or a file sent, and its content leaves the search. Something that feeds a
// Collection a Room uses (ADR-0082: one its agents know) is not removed: the refusal says how many Rooms and Collections would lose content.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

/** The Connection to Notion of the workspace, by the data source `connectedSources` gave it. */
async function notionConnection(deps: TestDeps, owner: AuthContext): Promise<string> {
  const listed = await listConnections(deps, owner);
  if (!listed.ok) throw new Error(listed.error.code);
  const notion = listed.value.find((connection) => connection.kind === "notion");
  if (!notion) throw new Error("no Connection to Notion");
  return notion.id;
}

/** A file sent by `owner`, indexed in the faked Core under its public id, as the Connectors take it there. */
async function sentFile(deps: TestDeps, owner: AuthContext, files: string, name: string): Promise<string> {
  const sent = await uploadLibraryFile(deps, owner, { name, content: new TextEncoder().encode(`# ${name}`) });
  if (!sent.ok) throw new Error(sent.error.code);
  deps.libraryIndex.addDocument(files, { documentId: toPublicId("file", sent.value.id), title: name, text: name });
  return sent.value.id;
}

type Items = Parameters<typeof createCollection>[2]["items"];

async function collectionOf(deps: TestDeps, owner: AuthContext, name: string, items: Items): Promise<string> {
  const created = await createCollection(deps, owner, { name, items });
  if (!created.ok) throw new Error(created.error.code);
  return created.value.id;
}

/** A new Room `name` whose agent, of the same name, knows `collectionIds` (ADR-0082). */
async function usedByNewRoom(deps: TestDeps, owner: AuthContext, collectionIds: string[], name = "Launch") {
  const room = await createRoom(deps, owner, { name });
  if (!room.ok) throw new Error(room.error.code);
  const agent = await createAgent(deps, owner, { ...ATLAS, name, collectionIds });
  if (!agent.ok) throw new Error(agent.error.code);
  const added = await addRoomAgent(deps, owner, {
    roomId: room.value.id,
    eventId: randomUUID(),
    agentId: agent.value.id,
  });
  if (!added.ok) throw new Error(added.error.code);
  return room.value.id;
}

const itemsOf = async (deps: TestDeps, owner: AuthContext, collectionId: string) => {
  const collection = await getCollection(deps, owner, collectionId);
  if (!collection.ok) throw new Error(collection.error.code);
  return collection.value.items.map((item) => [item.dataSourceId, item.nodeId]);
};

/** The removals the log of audit kept in the workspace: what nothing else reads yet. */
async function removalEntries(workspaceId: string) {
  const { rows } = await testWorker().db.$client.query<{ type: string; target: string }>(
    `select type, coalesce(connection_id, file_id)::text as target from audit_entry
     where workspace_id = $1 and type in ('connection.removed', 'file.removed') order by id`,
    [workspaceId],
  );
  return rows.map((row) => [row.type, row.target]);
}

// fails if: a removed Connection stays listed, keeps its credential, its connector or its data source in the Core, or
// the items of an unlinked Collection that point at it stay
it("an Owner removes a Connection: it leaves the list, the vault, the Connectors, the Core and the Collections", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const sources = await connectedSources(deps, owner.auth);
  const connectionId = await notionConnection(deps, owner.auth);
  const credentials = deps.connectionCredentials.credentials.length;
  const collectionId = await collectionOf(deps, owner.auth, "Wiki and Drive", [
    { dataSourceId: sources.notion },
    { dataSourceId: sources.drive },
  ]);

  const removed = await removeConnection(deps, owner.auth, connectionId);

  expect(removed).toEqual({ ok: true, value: undefined });
  const listed = await listConnections(deps, owner.auth);
  expect(listed.ok && listed.value.map((connection) => connection.kind)).toEqual(["google_drive"]);
  expect(deps.connectionCredentials.credentials.length).toBe(credentials - 1);
  expect(deps.librarySources.removedConnections).toEqual([
    { workspaceId: owner.auth.workspaceId, connectionId, dataSourceId: sources.notion },
  ]);
  expect(await itemsOf(deps, owner.auth, collectionId)).toEqual([[sources.drive, null]]);
  expect(await removalEntries(owner.auth.workspaceId)).toEqual([["connection.removed", connectionId]]);
});

// fails if: a second removal fails, or writes the log of audit again
it("removing a Connection twice does not fail nor write the log of audit twice", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  await connectedSources(deps, owner.auth);
  const connectionId = await notionConnection(deps, owner.auth);

  const first = await removeConnection(deps, owner.auth, connectionId);
  const second = await removeConnection(deps, owner.auth, connectionId);

  expect([first.ok, second.ok]).toEqual([true, true]);
  expect(await removalEntries(owner.auth.workspaceId)).toEqual([["connection.removed", connectionId]]);
});

// fails if: a member removes a Connection, or an Owner of another workspace learns it exists or removes it
it("a member is refused and an Owner of another workspace does not find the Connection; nothing changes", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");
  const outsider = await ownerOfNewWorkspace(deps, linus, "Globex");
  await connectedSources(deps, owner.auth);
  const connectionId = await notionConnection(deps, owner.auth);

  const byMember = await removeConnection(deps, member.auth, connectionId);
  const byOutsider = await removeConnection(deps, outsider.auth, connectionId);

  expect(byMember).toEqual({ ok: false, error: { code: "forbidden" } });
  expect(byOutsider).toEqual({ ok: false, error: { code: "connection_not_found" } });
  const listed = await listConnections(deps, owner.auth);
  expect(listed.ok && listed.value.map((connection) => connection.kind).sort()).toEqual(["google_drive", "notion"]);
  expect(deps.librarySources.removedConnections).toEqual([]);
  expect(await removalEntries(owner.auth.workspaceId)).toEqual([]);
});

// fails if: a Connection that feeds a Collection a Room uses is removed, or the refusal does not count the Rooms
// and the Collections
it("a Connection that feeds Collections Rooms use is refused with how many, and nothing changes", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const sources = await connectedSources(deps, owner.auth);
  const connectionId = await notionConnection(deps, owner.auth);
  const wiki = await collectionOf(deps, owner.auth, "Wiki", [{ dataSourceId: sources.notion }]);
  const both = await collectionOf(deps, owner.auth, "Everything", [
    { dataSourceId: sources.notion },
    { dataSourceId: sources.drive },
  ]);
  await collectionOf(deps, owner.auth, "Unlinked wiki", [{ dataSourceId: sources.notion }]);
  await usedByNewRoom(deps, owner.auth, [wiki], "Launch");
  await usedByNewRoom(deps, owner.auth, [both], "Sales");
  await usedByNewRoom(deps, owner.auth, [wiki, both], "Support");

  const removed = await removeConnection(deps, owner.auth, connectionId);

  expect(removed).toEqual({ ok: false, error: { code: "source_in_use", roomCount: 3, collectionCount: 2 } });
  expect(await itemsOf(deps, owner.auth, wiki)).toEqual([[sources.notion, null]]);
  expect(deps.librarySources.removedConnections).toEqual([]);
  expect(await removalEntries(owner.auth.workspaceId)).toEqual([]);
});

// fails if: an agent entering a Room with the Collection, holding it while the removal counts its Rooms, is not seen,
// so the Room loses the content without the Owner being told
it("an agent entering with the Collection when the Owner removes the Connection is waited for, and the removal is refused", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const sources = await connectedSources(deps, owner.auth);
  const connectionId = await notionConnection(deps, owner.auth);
  const wiki = await collectionOf(deps, owner.auth, "Wiki", [{ dataSourceId: sources.notion }]);
  const room = await createRoom(deps, owner.auth, { name: "Launch" });
  if (!room.ok) throw new Error(room.error.code);
  const agent = await createAgent(deps, owner.auth, { ...ATLAS, collectionIds: [wiki] });
  if (!agent.ok) throw new Error(agent.error.code);

  // The entry stops at its first write, which points at the Owner's row, holding the Collection; the removal then
  // waits for the Collection.
  const [linked, removed] = await holdingPerson(owner.auth, async () => {
    const link = await startAndWait(1, () =>
      addRoomAgent(deps, owner.auth, { roomId: room.value.id, eventId: randomUUID(), agentId: agent.value.id }),
    );
    const removal = await startAndWait(2, () => removeConnection(deps, owner.auth, connectionId));
    return [link.pending, removal.pending] as const;
  });

  expect((await linked).ok).toBe(true);
  expect(await removed).toEqual({ ok: false, error: { code: "source_in_use", roomCount: 1, collectionCount: 1 } });
  expect(await itemsOf(deps, owner.auth, wiki)).toEqual([[sources.notion, null]]);
});

// fails if: the Connectors down leave the removal answered as done, or its repetition does not reach them
it("with the Connectors down the removal answers source_unavailable, and its repetition finishes it", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const sources = await connectedSources(deps, owner.auth);
  const connectionId = await notionConnection(deps, owner.auth);
  deps.librarySources.failRemovals();

  const failed = await removeConnection(deps, owner.auth, connectionId);
  deps.librarySources.answerRemovals();
  const again = await removeConnection(deps, owner.auth, connectionId);

  expect(failed).toEqual({ ok: false, error: { code: "source_unavailable" } });
  expect(again).toEqual({ ok: true, value: undefined });
  expect(deps.librarySources.removedConnections).toEqual([
    { workspaceId: owner.auth.workspaceId, connectionId, dataSourceId: sources.notion },
  ]);
  expect(await removalEntries(owner.auth.workspaceId)).toEqual([["connection.removed", connectionId]]);
});

// fails if: a removed file stays listed or in the Connectors, the item that chose it stays, or a second removal fails
// or writes the log of audit again
it("an Owner removes a file: it leaves the list and the Collections, once in the log of audit", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const sources = await connectedSources(deps, owner.auth);
  const plan = await sentFile(deps, owner.auth, sources.files, "Plan.md");
  await sentFile(deps, owner.auth, sources.files, "Notes.md");
  const collectionId = await collectionOf(deps, owner.auth, "Plans", [
    { dataSourceId: sources.files, nodeId: toPublicId("file", plan) },
    { dataSourceId: sources.drive },
  ]);

  const first = await removeLibraryFile(deps, owner.auth, plan);
  const second = await removeLibraryFile(deps, owner.auth, plan);

  expect([first, second]).toEqual([
    { ok: true, value: undefined },
    { ok: true, value: undefined },
  ]);
  const listed = await listLibraryFiles(deps, owner.auth);
  expect(listed.ok && listed.value.files.map((file) => file.name)).toEqual(["Notes.md"]);
  expect(await itemsOf(deps, owner.auth, collectionId)).toEqual([[sources.drive, null]]);
  expect(await removalEntries(owner.auth.workspaceId)).toEqual([["file.removed", plan]]);
});

// fails if: a file in a Collection linked to a Room, chosen alone or with all the files, is removed
it("a file that feeds a Collection linked to a Room, alone or with all the files, is refused", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const sources = await connectedSources(deps, owner.auth);
  const plan = await sentFile(deps, owner.auth, sources.files, "Plan.md");
  const notes = await sentFile(deps, owner.auth, sources.files, "Notes.md");
  const planOnly = await collectionOf(deps, owner.auth, "Plan", [
    { dataSourceId: sources.files, nodeId: toPublicId("file", plan) },
  ]);
  const allFiles = await collectionOf(deps, owner.auth, "All files", [{ dataSourceId: sources.files }]);
  await usedByNewRoom(deps, owner.auth, [planOnly], "Launch");

  const byItself = await removeLibraryFile(deps, owner.auth, plan);
  await usedByNewRoom(deps, owner.auth, [allFiles], "Sales");
  const withAll = await removeLibraryFile(deps, owner.auth, notes);

  expect(byItself).toEqual({ ok: false, error: { code: "source_in_use", roomCount: 1, collectionCount: 1 } });
  expect(withAll).toEqual({ ok: false, error: { code: "source_in_use", roomCount: 1, collectionCount: 1 } });
  const listed = await listLibraryFiles(deps, owner.auth);
  expect(listed.ok && listed.value.files.map((file) => file.name)).toEqual(["Notes.md", "Plan.md"]);
  expect(await removalEntries(owner.auth.workspaceId)).toEqual([]);
});

// fails if: a member removes a file, or an Owner of another workspace removes it or learns it exists
it("a member is refused and an Owner of another workspace does not find the file; nothing changes", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");
  const outsider = await ownerOfNewWorkspace(deps, linus, "Globex");
  const sources = await connectedSources(deps, owner.auth);
  const plan = await sentFile(deps, owner.auth, sources.files, "Plan.md");

  const byMember = await removeLibraryFile(deps, member.auth, plan);
  const byOutsider = await removeLibraryFile(deps, outsider.auth, plan);

  expect(byMember).toEqual({ ok: false, error: { code: "forbidden" } });
  expect(byOutsider).toEqual({ ok: false, error: { code: "file_not_found" } });
  const listed = await listLibraryFiles(deps, owner.auth);
  expect(listed.ok && listed.value.files.map((file) => file.name)).toEqual(["Plan.md"]);
  expect(await removalEntries(owner.auth.workspaceId)).toEqual([]);
});

// fails if: the repetition of a removal checks the Rooms before it sees the file was removed, so a Collection of every
// file linked since refuses what is already done
it("a file removed, then all the files linked to a Room, is removed again with the same answer", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const sources = await connectedSources(deps, owner.auth);
  const plan = await sentFile(deps, owner.auth, sources.files, "Plan.md");

  const first = await removeLibraryFile(deps, owner.auth, plan);
  const allFiles = await collectionOf(deps, owner.auth, "All files", [{ dataSourceId: sources.files }]);
  await usedByNewRoom(deps, owner.auth, [allFiles], "Launch");
  const again = await removeLibraryFile(deps, owner.auth, plan);

  expect(first).toEqual({ ok: true, value: undefined });
  expect(again).toEqual({ ok: true, value: undefined });
  expect(await itemsOf(deps, owner.auth, allFiles)).toEqual([[sources.files, null]]);
  expect(await removalEntries(owner.auth.workspaceId)).toEqual([["file.removed", plan]]);
});

// fails if: a file of another workspace is checked against the Rooms of the Owner's, and the refusal tells it exists
it("a file of another workspace is not found, even when that Owner's files feed a Room", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const outsider = await ownerOfNewWorkspace(deps, linus, "Globex");
  const sources = await connectedSources(deps, owner.auth);
  const theirs = await connectedSources(deps, outsider.auth);
  const plan = await sentFile(deps, owner.auth, sources.files, "Plan.md");
  const allFiles = await collectionOf(deps, outsider.auth, "All files", [{ dataSourceId: theirs.files }]);
  await usedByNewRoom(deps, outsider.auth, [allFiles], "Launch");

  const byOutsider = await removeLibraryFile(deps, outsider.auth, plan);

  expect(byOutsider).toEqual({ ok: false, error: { code: "file_not_found" } });
  const listed = await listLibraryFiles(deps, owner.auth);
  expect(listed.ok && listed.value.files.map((file) => file.name)).toEqual(["Plan.md"]);
  expect(await removalEntries(outsider.auth.workspaceId)).toEqual([]);
});

/**
 * Atlas's reply in Ada's Room cites a file sent and a Notion page, both in the Collection Product docs, which the Room
 * uses through Atlas; then Atlas forgets Product docs, so neither is in use. Returns what the tests remove.
 */
async function citedThenUnlinked(deps: TestDeps) {
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  const { collectionId, notion, files } = await connectedCollectionInRoom(deps, owner, roomId);
  const fileId = await sentFile(deps, owner, files, "Support plan.md");
  deps.libraryIndex.addDocument(notion, { documentId: "page-pricing", title: "Pricing", text: "Support plan pricing" });
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  await changeRunState(deps, owner, { runId: run.runId, status: "working" });
  const cite = (ref: string, documentId: string, dataSourceId: string, file: string | null) => ({
    ref,
    sourceKind: file === null ? ("notion" as const) : ("file" as const),
    title: documentId,
    sourceUrl: file === null ? `https://source.test/${documentId}` : null,
    fileId: file,
    snippet: "The passage the agent read.",
    documentId,
    dataSourceId,
  });
  const posted = await postRunReply(deps, owner, {
    runId: run.runId,
    text: "The plan :cite[aaa] and its price :cite[bbb].",
    sources: [cite("aaa", toPublicId("file", fileId), files, fileId), cite("bbb", "page-pricing", notion, null)],
  });
  if (!posted.ok) throw new Error(posted.error.code);
  const log = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  const replySeq = log.ok ? log.value.events.find((event) => event.author.type === "agent")?.seq : undefined;
  if (replySeq === undefined) throw new Error("no reply was posted");
  await roomAgentsForget(deps, owner, roomId, collectionId);
  return { owner, roomId, agentId, replySeq, collectionId, fileId };
}

const foundIn = async (deps: TestDeps, owner: AuthContext, roomId: string, agentId: string) => {
  const scope = await readRoomSearchScope(deps, owner, { roomId, agentId, agentToolIds: [] });
  if (scope === undefined) throw new Error("the Room has no scope");
  const searched = await searchRoomLibrary(deps, owner, { query: "support plan", topK: 8, scope });
  return searched.kind === "found" ? searched.hits.map((hit) => hit.documentId).sort() : [];
};

const deletedCitations = async (deps: TestDeps, owner: AuthContext, roomId: string, replySeq: number) => {
  const states = await listCitationStates(deps, owner, { roomId, seqs: [replySeq] });
  return states.ok ? (states.value[0]?.citations ?? []).map((citation) => citation.deletedAtSource) : [];
};

// fails if: a file removed after the Room stopped using its Collection is still found by the agent's search once the
// Collection is back, or its old citation does not read as deleted
it("a removed file is no longer found by the agent's search, and its old citation reads as deleted", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, replySeq, collectionId, fileId } = await citedThenUnlinked(deps);

  const removed = await removeLibraryFile(deps, owner, fileId);
  await roomAgentsKnow(deps, owner, roomId, collectionId);

  expect(removed).toEqual({ ok: true, value: undefined });
  expect(await foundIn(deps, owner, roomId, agentId)).toEqual(["page-pricing"]);
  expect(await deletedCitations(deps, owner, roomId, replySeq)).toEqual([true, false]);
});

// fails if: a removed Connection's documents are still found by the agent's search, or its old citations do not read
// as deleted
it("a removed Connection's documents are no longer found, and its old citations read as deleted", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, replySeq, collectionId } = await citedThenUnlinked(deps);

  const removed = await removeConnection(deps, owner, await notionConnection(deps, owner));
  await roomAgentsKnow(deps, owner, roomId, collectionId);

  expect(removed).toEqual({ ok: true, value: undefined });
  expect(await foundIn(deps, owner, roomId, agentId)).toEqual([expect.stringMatching(/^file_/)]);
  expect(await deletedCitations(deps, owner, roomId, replySeq)).toEqual([false, true]);
});
