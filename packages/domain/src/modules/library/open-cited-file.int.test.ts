import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { collectionInRoom } from "../../testing/library.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { listRoomEvents } from "../rooms/index.ts";
import { changeRunState, postRunReply, queueRuns } from "../runs/index.ts";
import { openCitedFile } from "./open-cited-file.ts";

// #250, item 5: the file sent that a citation points at opens only for who reads the Room the message is in.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const carl = { subject: "google-carl", email: "carl@globex.test", name: "Carl" };

const DATA_SOURCE = "0199e5c2-7f3a-7b4c-8d5e-000000000001";

/**
 * Ada's Room with Atlas, whose reply cites the file memo.md (citation 1) and a Notion page (citation 2); `replySeq`
 * is the reply's seq, `fileId` the file's.
 */
async function citedFile(deps: TestDeps) {
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  const stored = await deps.librarySources.storeFile({
    workspaceId: owner.workspaceId,
    connectionId: "0199e5c2-7f3a-7b4c-8d5e-000000000002",
    dataSourceId: DATA_SOURCE,
    name: "memo.md",
    kind: "md",
    content: new TextEncoder().encode("The review is on Thursday."),
    uploadedBy: owner.userId,
  });
  // The gate posts only citations the Room's slices cover (#308): a Collection of the whole data source.
  await collectionInRoom(deps, owner, roomId, {
    name: "Acme",
    source: { name: "Acme files", kind: "upload", id: DATA_SOURCE },
    documents: [],
  });
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  await changeRunState(deps, owner, { runId: run.runId, status: "working" });
  await postRunReply(deps, owner, {
    runId: run.runId,
    text: "Thursday :cite[m7q], Friday :cite[k3x].",
    sources: [
      {
        ref: "m7q",
        sourceKind: "file",
        title: "memo.md",
        sourceUrl: null,
        fileId: stored.id,
        snippet: "The review is on Thursday.",
        documentId: `file_${stored.id}`,
        dataSourceId: DATA_SOURCE,
      },
      {
        ref: "k3x",
        sourceKind: "notion",
        title: "Launch plan",
        sourceUrl: "https://www.notion.so/acme/launch-plan",
        fileId: null,
        snippet: "We ship on Friday.",
        documentId: "page-launch-plan",
        dataSourceId: DATA_SOURCE,
      },
    ],
  });
  const log = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  const reply = log.ok ? log.value.events.find((e) => e.type === "message.posted" && e.author.type === "agent") : null;
  if (!reply) throw new Error("no reply was posted");
  return { owner, roomId, requestSeq, replySeq: reply.seq, fileId: stored.id };
}

const open = (deps: TestDeps, auth: AuthContext, roomId: string, seq: number, number: number) =>
  openCitedFile(deps, auth, { roomId, seq, number });

// fails if: who reads the Room cannot open the file a reply cites, or gets an address not asked of the Connectors
it("who reads the Room opens the file a reply cites, at the address the Connectors give", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, replySeq, fileId } = await citedFile(deps);

  expect(await open(deps, owner, roomId, replySeq, 1)).toEqual({
    ok: true,
    value: { url: `https://files.test/${owner.workspaceId}/${fileId}` },
  });
});

// fails if: a person of the workspace who does not read the Room, or one of another workspace, gets the file, or
// learns from the answer that the Room or the message exists
it("a person who does not read the Room, or of another workspace, gets room_not_found", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, replySeq } = await citedFile(deps);
  const { auth: outsideRoom } = await personIn(deps, owner.workspaceId, bea, "member");
  const { auth: otherWorkspace } = await ownerOfNewWorkspace(deps, carl, "Globex");

  expect(await open(deps, outsideRoom, roomId, replySeq, 1)).toEqual({ ok: false, error: { code: "room_not_found" } });
  expect(await open(deps, otherWorkspace, roomId, replySeq, 1)).toEqual({
    ok: false,
    error: { code: "room_not_found" },
  });
});

// fails if: a citation that is not of a file, one the reply does not have, or a message that is not a reply with
// citations opens something
it.each([
  ["a citation of a page", "reply", 2],
  ["a number the reply does not have", "reply", 3],
  ["a person's message", "request", 1],
  ["a seq past the log", "past", 1],
] as const)("%s is citation_not_found", async (_case, which, number) => {
  const deps = makeTestDeps();
  const { owner, roomId, requestSeq, replySeq } = await citedFile(deps);
  const seq = { reply: replySeq, request: requestSeq, past: replySeq + 100 }[which];

  expect(await open(deps, owner, roomId, seq, number)).toEqual({ ok: false, error: { code: "citation_not_found" } });
});
