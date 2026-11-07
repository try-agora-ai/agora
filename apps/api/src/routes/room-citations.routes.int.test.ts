import {
  AgentResponse,
  CitationStatesResponse,
  fromPublicId,
  Problem,
  RoomCreatedResponse,
  RoomEventsResponse,
  WorkspaceResponse,
} from "@agora/contracts";
import { changeRunState, postRunReply } from "@agora/domain";
import { collectionInRoom, joinWorkspace, makeTestDeps, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #250, item 5: the file sent that a citation of an agent's reply points at opens through the API, for who reads the
// Room, by a redirect to the address the Connectors give.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const zed = { subject: "google-zed", email: "zed@globex.test", name: "Zed" };

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;

const json = (session: Headers) => ({ ...Object.fromEntries(session), "content-type": "application/json" });
const post = (app: App, session: Headers, path: string, body: object) =>
  app.request(path, { method: "POST", headers: json(session), body: JSON.stringify(body) });

/**
 * Ada's Room "Launch" with Atlas, whose reply cites the file memo.md as citation 1, and the path that opens it; Bea
 * is in the workspace, not in the Room.
 */
async function citedFile(app: App, deps: TestDeps) {
  const session = await signIn(deps, "google", ada);
  const workspace = await expectJson(await post(app, session, "/workspaces", { name: "Acme" }), 201, WorkspaceResponse);
  const roomId = (await expectJson(await post(app, session, "/rooms", { name: "Launch" }), 201, RoomCreatedResponse))
    .id;
  const atlas = await expectJson(
    await post(app, session, "/agents", {
      name: "Atlas",
      description: "",
      instructions: "Be brief.",
      model: "test-small",
    }),
    201,
    AgentResponse,
  );
  await post(app, session, `/rooms/${roomId}/agents`, { eventId: crypto.randomUUID(), agentId: atlas.id });
  await post(app, session, `/rooms/${roomId}/messages`, {
    eventId: crypto.randomUUID(),
    text: "@Atlas sum it up",
    mentions: [{ type: "agent", id: atlas.id }],
    mentionSpans: [{ start: 0, end: 6, type: "agent", id: atlas.id }],
  });
  const [launched] = deps.runLauncher.launched;
  if (!launched) throw new Error("no run was launched");
  const auth = { userId: launched.requestedBy, workspaceId: launched.workspaceId, role: launched.role };
  const stored = await deps.librarySources.storeFile({
    workspaceId: auth.workspaceId,
    connectionId: "0199e5c2-7f3a-7b4c-8d5e-000000000002",
    dataSourceId: "0199e5c2-7f3a-7b4c-8d5e-000000000001",
    name: "memo.md",
    kind: "md",
    content: new TextEncoder().encode("The review is on Thursday."),
    uploadedBy: auth.userId,
  });
  // The gate posts only citations the Room's slices cover (#308): a Collection of the whole data source.
  await collectionInRoom(deps, auth, launched.roomId, {
    name: "Files",
    source: { name: "Files", kind: "upload", id: "0199e5c2-7f3a-7b4c-8d5e-000000000001" },
    documents: [],
  });
  await changeRunState(deps, auth, { runId: launched.runId, status: "working" });
  await postRunReply(deps, auth, {
    runId: launched.runId,
    text: "Thursday :cite[m7q].",
    sources: [
      {
        ref: "m7q",
        sourceKind: "file",
        title: "memo.md",
        sourceUrl: null,
        fileId: stored.id,
        snippet: "The review is on Thursday.",
        documentId: `file_${stored.id}`,
        dataSourceId: "0199e5c2-7f3a-7b4c-8d5e-000000000001",
      },
    ],
  });
  const beaSession = await signIn(deps, "google", bea);
  await joinWorkspace(deps, beaSession, fromPublicId("workspace", workspace.id) ?? "", "member");
  const { events } = await expectJson(
    await app.request(`/rooms/${roomId}/events`, { headers: session }),
    200,
    RoomEventsResponse,
  );
  const reply = events.find((event) => event.type === "message.posted" && event.author.type === "agent");
  const pathOf = (citation: number) => `/rooms/${roomId}/messages/${reply?.seq}/citations/${citation}/file`;
  const replySeq = reply?.seq ?? 0;
  return { session, beaSession, pathOf, fileId: stored.id, workspaceId: auth.workspaceId, roomId, replySeq };
}

// fails if: who reads the Room is not redirected to the file's address, or the address is not the Connectors'
it("who reads the Room is redirected to the address of the file a reply cites", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, pathOf, fileId, workspaceId } = await citedFile(app, deps);

  const opened = await app.request(pathOf(1), { headers: session });

  expect({ status: opened.status, location: opened.headers.get("location") }).toEqual({
    status: 302,
    location: `https://files.test/${workspaceId}/${fileId}`,
  });
  expect(opened.headers.get("cache-control")).toBe("no-store");
});

// fails if: a person who does not read the Room, or one of another workspace, gets the file or learns it exists
it("a person who does not read the Room, or of another workspace, gets 404 as for a citation that does not exist", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, beaSession, pathOf } = await citedFile(app, deps);
  const zedSession = await signIn(deps, "google", zed);
  await post(app, zedSession, "/workspaces", { name: "Globex" });

  for (const [who, headers, path] of [
    ["not in the Room", beaSession, pathOf(1)],
    ["of another workspace", zedSession, pathOf(1)],
    ["a citation the reply does not have", session, pathOf(2)],
  ] as const) {
    const refused = await app.request(path, { headers });
    expect({ who, problem: await expectJson(refused, 404, Problem) }).toMatchObject({
      who,
      problem: { code: "not_found" },
    });
  }
});

// fails if: the state of the citations is not read for who reads the Room, says a document cited from a data source the
// Core does not have is still there, or tells anything to someone who does not read the Room (#285)
it("the citations of replies read with their state for who reads the Room, and 404 for anyone else", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, beaSession, roomId, replySeq } = await citedFile(app, deps);
  const path = `/rooms/${roomId}/citations?seqs=1,${replySeq}`;

  const states = await expectJson(await app.request(path, { headers: session }), 200, CitationStatesResponse);
  // The file's data source is not in the Core: the document is no longer anywhere the agent could find it.
  expect(states).toEqual({
    messages: [
      {
        seq: replySeq,
        citations: [{ number: 1, location: null, deletedAtSource: true, uploadedBy: null, inCollectionFolder: false }],
      },
    ],
  });
  expect((await expectJson(await app.request(path, { headers: beaSession }), 404, Problem)).code).toBe("not_found");
});

// fails if: a list of seqs that is not one, or longer than a page of the log, reaches the Core
it("the seqs of the citations to read are numbers, at most 50", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, roomId } = await citedFile(app, deps);
  const many = Array.from({ length: 51 }, (_, i) => i + 1).join(",");

  for (const seqs of ["", "a", "1,,2", "0", many]) {
    const refused = await app.request(`/rooms/${roomId}/citations?seqs=${seqs}`, { headers: session });
    expect({ seqs, status: refused.status }).toEqual({ seqs, status: 400 });
  }
  expect(deps.libraryIndex.finds).toEqual([]);
});
