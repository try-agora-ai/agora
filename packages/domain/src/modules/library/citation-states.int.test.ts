import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { connectedCollectionInRoom } from "../../testing/library.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { listRoomEvents } from "../rooms/index.ts";
import { changeRunState, postRunReply, queueRuns } from "../runs/index.ts";
import { createCollection } from "./create-collection.ts";
import { grantAccess } from "./grant-access.ts";
import { linkCollection } from "./link-collection.ts";
import { listCitationStates } from "./list-citation-states.ts";
import { uploadCollectionFile } from "./upload-collection-file.ts";
import { uploadLibraryFile } from "./upload-library-file.ts";

const encode = (text: string) => new TextEncoder().encode(text);

// #285: what a citation of an agent's reply is now, read when asked and never written into the event (events do not
// change): where the document is, and whether it left its source.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const carl = { subject: "google-carl", email: "carl@globex.test", name: "Carl" };

type Source = Parameters<typeof postRunReply>[2]["sources"] extends (infer S)[] | undefined ? S : never;

async function reply(
  deps: TestDeps,
  owner: AuthContext,
  room: { roomId: string; agentId: string },
  text: string,
  sources: Source[],
  triggerSeq: number,
) {
  const [run] = await queueRuns(deps, owner, { roomId: room.roomId, triggerSeq, agentIds: [room.agentId] });
  if (!run) throw new Error("no run was queued");
  await changeRunState(deps, owner, { runId: run.runId, status: "working" });
  const posted = await postRunReply(deps, owner, { runId: run.runId, text, sources });
  if (!posted.ok) throw new Error(posted.error.code);
}

/**
 * Ada's Room with Atlas and the Collection Product docs of a Notion ("Product wiki"), a Drive (agora-admin@acme.test)
 * and the files. Atlas's reply cites a Notion page (1), a Drive document (2) and a file (3); `replySeq` is its seq.
 */
async function citedReply(deps: TestDeps) {
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  const { notion, drive, files } = await connectedCollectionInRoom(deps, owner, roomId);
  const fileId = "0199e5c2-7f3a-7b4c-8d5e-0000000000f1";
  deps.libraryIndex.addDocument(notion, { documentId: "page-pricing", title: "Pricing 2025", text: "Annual plans" });
  deps.libraryIndex.addDocument(drive, { documentId: "doc-review", title: "Pricing review", text: "Legal" });
  deps.libraryIndex.addDocument(files, { documentId: `file_${fileId}`, title: "Support plan.pdf", text: "Runbook" });
  const cite = (
    ref: string,
    sourceKind: "notion" | "google_drive" | "file",
    documentId: string,
    dataSourceId: string,
  ) => ({
    ref,
    sourceKind,
    title: documentId,
    sourceUrl: sourceKind === "file" ? null : `https://source.test/${documentId}`,
    fileId: sourceKind === "file" ? fileId : null,
    snippet: "The passage the agent read.",
    documentId,
    dataSourceId,
  });
  await reply(
    deps,
    owner,
    { roomId, agentId },
    "Annual :cite[aaa], legal :cite[bbb], runbook :cite[ccc].",
    [
      cite("aaa", "notion", "page-pricing", notion),
      cite("bbb", "google_drive", "doc-review", drive),
      cite("ccc", "file", `file_${fileId}`, files),
    ],
    requestSeq,
  );
  const log = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  const posted = log.ok ? log.value.events.find((e) => e.type === "message.posted" && e.author.type === "agent") : null;
  if (!posted) throw new Error("no reply was posted");
  return { owner, roomId, requestSeq, replySeq: posted.seq, notion };
}

// fails if: a document that left its source still reads as there, one still there reads as deleted, the place of the
// document is missing, or the reading changes the event
it("a citation of a document gone from the index reads as deleted at the source, each with where the document is", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, requestSeq, replySeq, notion } = await citedReply(deps);
  const before = await listRoomEvents(deps, owner, { roomId, limit: 50 });

  // The sweep of the Connectors took the page out of the Core (ADR-0049).
  deps.libraryIndex.removeDocument(notion, "page-pricing");
  const states = await listCitationStates(deps, owner, { roomId, seqs: [requestSeq, replySeq] });

  expect(states).toEqual({
    ok: true,
    value: [
      {
        seq: replySeq,
        citations: [
          { number: 1, location: "Product wiki", deletedAtSource: true, uploadedBy: null, inCollectionFolder: false },
          {
            number: 2,
            location: "agora-admin@acme.test",
            deletedAtSource: false,
            uploadedBy: null,
            inCollectionFolder: false,
          },
          { number: 3, location: null, deletedAtSource: false, uploadedBy: null, inCollectionFolder: false },
        ],
      },
    ],
  });
  expect(await listRoomEvents(deps, owner, { roomId, limit: 50 })).toEqual(before);
});

// fails if: the reading asks the Core once per citation instead of once per data source
it("the citations of a reply are checked with one question to the Core per data source", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, replySeq } = await citedReply(deps);
  deps.libraryIndex.finds.length = 0;

  await listCitationStates(deps, owner, { roomId, seqs: [replySeq] });

  expect(deps.libraryIndex.finds.map((find) => find.nodeIds)).toEqual([
    ["page-pricing"],
    ["doc-review"],
    ["file_0199e5c2-7f3a-7b4c-8d5e-0000000000f1"],
  ]);
});

// fails if: more ids than the Core takes go in one call (it refuses over 256), or a document past the first call is
// left unasked and reads as deleted
it("257 documents of one data source are asked in calls of 256 and 1, and all read as still there", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  const { notion } = await connectedCollectionInRoom(deps, owner, roomId);
  const ids = Array.from({ length: 257 }, (_, i) => `page-${i + 1}`);
  for (const id of ids) deps.libraryIndex.addDocument(notion, { documentId: id, title: id, text: "Plans" });
  await reply(
    deps,
    owner,
    { roomId, agentId },
    ids.map((id) => `:cite[${id}]`).join(" "),
    ids.map((id) => ({
      ref: id,
      sourceKind: "notion" as const,
      title: id,
      sourceUrl: `https://source.test/${id}`,
      fileId: null,
      snippet: "The passage the agent read.",
      documentId: id,
      dataSourceId: notion,
    })),
    requestSeq,
  );
  const log = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  const posted = log.ok ? log.value.events.find((e) => e.type === "message.posted" && e.author.type === "agent") : null;
  if (!posted) throw new Error("no reply was posted");
  deps.libraryIndex.finds.length = 0;

  const states = await listCitationStates(deps, owner, { roomId, seqs: [posted.seq] });

  expect(deps.libraryIndex.finds.map((find) => find.nodeIds.length)).toEqual([256, 1]);
  const citations = states.ok ? (states.value[0]?.citations ?? []) : [];
  expect(citations.length).toBe(257);
  expect(citations.filter((citation) => citation.deletedAtSource)).toEqual([]);
});

// fails if: a person who does not read the Room, or one of another workspace, learns anything of its citations
it("who does not read the Room, or is of another workspace, gets room_not_found", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, replySeq } = await citedReply(deps);
  const outsider = await personIn(deps, owner.workspaceId, bea, "member");
  const other = await ownerOfNewWorkspace(deps, carl, "Globex");

  for (const person of [outsider.auth, other.auth]) {
    expect(await listCitationStates(deps, person, { roomId, seqs: [replySeq] })).toEqual({
      ok: false,
      error: { code: "room_not_found" },
    });
  }
  expect(deps.libraryIndex.finds).toEqual([]);
});

// fails if: the citation of a file sent does not say who sent it, a citation of another document says someone, or a
// file of another workspace with the same id names its sender here (#298)
it("a citation of a file sent says who sent it, and nothing of a file of another workspace", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  const { notion, files } = await connectedCollectionInRoom(deps, owner, roomId);
  const sent = await uploadLibraryFile(deps, owner, { name: "Support plan.md", content: encode("Runbook") });
  if (!sent.ok) throw new Error(sent.error.code);
  const elsewhere = await ownerOfNewWorkspace(deps, carl, "Globex");
  const foreign = await uploadLibraryFile(deps, elsewhere.auth, { name: "Theirs.md", content: encode("Theirs") });
  if (!foreign.ok) throw new Error(foreign.error.code);
  deps.libraryIndex.addDocument(notion, { documentId: "page-pricing", title: "Pricing 2025", text: "Annual plans" });
  for (const file of [sent.value, foreign.value]) {
    deps.libraryIndex.addDocument(files, { documentId: `file_${file.id}`, title: file.name, text: "Runbook" });
  }
  const cite = (ref: string, documentId: string, dataSourceId: string, fileId: string | null) => ({
    ref,
    sourceKind: fileId === null ? ("notion" as const) : ("file" as const),
    title: documentId,
    sourceUrl: fileId === null ? `https://source.test/${documentId}` : null,
    fileId,
    snippet: "The passage the agent read.",
    documentId,
    dataSourceId,
  });
  await reply(
    deps,
    owner,
    { roomId, agentId },
    "Annual :cite[aaa], runbook :cite[bbb], theirs :cite[ccc].",
    [
      cite("aaa", "page-pricing", notion, null),
      cite("bbb", `file_${sent.value.id}`, files, sent.value.id),
      cite("ccc", `file_${foreign.value.id}`, files, foreign.value.id),
    ],
    requestSeq,
  );
  const log = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  const replySeq = log.ok ? log.value.events.find((e) => e.author.type === "agent")?.seq : undefined;
  if (replySeq === undefined) throw new Error("no reply was posted");

  const states = await listCitationStates(deps, owner, { roomId, seqs: [replySeq] });

  expect(states.ok && states.value[0]?.citations.map(({ number, uploadedBy }) => ({ number, uploadedBy }))).toEqual([
    { number: 1, uploadedBy: null },
    { number: 2, uploadedBy: "Ada" },
    { number: 3, uploadedBy: null },
  ]);
});

// fails if: a citation of a file of a Collection's own folder reads as one of the workspace's Files, or loses who sent
// it (#955)
it("a citation of a file of a Collection's folder says so, with who sent it", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  const { files } = await connectedCollectionInRoom(deps, owner, roomId);
  const { auth: maintainer } = await personIn(deps, owner.workspaceId, bea, "member");
  const people = await createCollection(deps, owner, { name: "People", items: [] });
  if (!people.ok) throw new Error(people.error.code);
  await grantAccess(deps, owner, { collectionId: people.value.id, userId: maintainer.userId, role: "maintainer" });
  const sent = await uploadCollectionFile(deps, maintainer, people.value.id, { name: "Plan.md", content: encode("#") });
  const library = await uploadLibraryFile(deps, owner, { name: "Handbook.md", content: encode("#") });
  if (!sent.ok || !library.ok) throw new Error("Upload refused");
  const folder = deps.librarySources.received.find((file) => file.name === "Plan.md")?.dataSourceId ?? "";
  // The reply cites only what the Room's Collections hold, as the Core indexed it.
  await linkCollection(deps, owner, { roomId, eventId: randomUUID(), collectionId: people.value.id });
  deps.libraryIndex.addDocument(folder, { documentId: `file_${sent.value.id}`, title: "Plan.md", text: "Plan" });
  deps.libraryIndex.addDocument(files, { documentId: `file_${library.value.id}`, title: "Handbook.md", text: "Hb" });
  const cite = (ref: string, fileId: string, dataSourceId: string) => ({
    ref,
    sourceKind: "file" as const,
    title: fileId,
    sourceUrl: null,
    fileId,
    snippet: "The passage the agent read.",
    documentId: `file_${fileId}`,
    dataSourceId,
    // A file chosen alone covers the document of that file (its own node).
    parents: [`file_${fileId}`],
  });
  await reply(
    deps,
    owner,
    { roomId, agentId },
    "Plan :cite[aaa], handbook :cite[bbb].",
    [cite("aaa", sent.value.id, folder), cite("bbb", library.value.id, files)],
    requestSeq,
  );
  const log = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  const replySeq = log.ok ? log.value.events.find((e) => e.author.type === "agent")?.seq : undefined;
  if (replySeq === undefined) throw new Error("no reply was posted");

  const states = await listCitationStates(deps, owner, { roomId, seqs: [replySeq] });

  expect(
    states.ok &&
      states.value[0]?.citations.map(({ number, uploadedBy, inCollectionFolder }) => ({
        number,
        uploadedBy,
        inCollectionFolder,
      })),
  ).toEqual([
    { number: 1, uploadedBy: "Bea", inCollectionFolder: true },
    { number: 2, uploadedBy: "Ada", inCollectionFolder: false },
  ]);
});

// fails if: the files whose senders are read go to the Connectors more than 256 at a time, or once more with none, a citation without a file id
// or of a source no Connection holds is looked up, or that source breaks the reading (#298, #955)
it("who sent the cited files is read 256 at a time, only for files of the Connections of the files", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  const { notion, files } = await connectedCollectionInRoom(deps, owner, roomId);
  // A data source no Connection of the workspace holds, in a Collection of the Room.
  const loose = deps.libraryIndex.addDataSource(owner.workspaceId, { name: "Uploads", kind: "upload" });
  const other = await createCollection(deps, owner, { name: "Uploads", items: [{ dataSourceId: loose }] });
  if (!other.ok) throw new Error(other.error.code);
  await linkCollection(deps, owner, { roomId, eventId: randomUUID(), collectionId: other.value.id });
  const fileIds = Array.from({ length: 512 }, () => randomUUID());
  const sources = [
    ...fileIds.map((fileId) => ({ ref: fileId, fileId, dataSourceId: files, sourceKind: "file" as const })),
    { ref: "nofile", fileId: null, dataSourceId: files, sourceKind: "file" as const },
    { ref: "page", fileId: null, dataSourceId: notion, sourceKind: "notion" as const },
    { ref: "loose", fileId: randomUUID(), dataSourceId: loose, sourceKind: "file" as const },
  ].map((source) => {
    deps.libraryIndex.addDocument(source.dataSourceId, { documentId: source.ref, title: source.ref, text: "Plans" });
    return {
      ...source,
      title: source.ref,
      sourceUrl: source.sourceKind === "notion" ? "https://source.test/page" : null,
      snippet: "The passage the agent read.",
      documentId: source.ref,
    };
  });
  await reply(deps, owner, { roomId, agentId }, sources.map((s) => `:cite[${s.ref}]`).join(" "), sources, requestSeq);
  const log = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  const replySeq = log.ok ? log.value.events.find((e) => e.author.type === "agent")?.seq : undefined;
  if (replySeq === undefined) throw new Error("no reply was posted");
  const lookups = vi.spyOn(deps.librarySources, "listFiles");

  const states = await listCitationStates(deps, owner, { roomId, seqs: [replySeq] });

  expect(lookups.mock.calls.map(([, , ids]) => ids?.length)).toEqual([256, 256]);
  const citations = states.ok ? (states.value[0]?.citations ?? []) : [];
  expect(citations.length).toBe(515);
  expect(citations.filter((citation) => citation.inCollectionFolder || citation.uploadedBy !== null)).toEqual([]);
});
