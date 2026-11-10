import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeAgentRuntime } from "../../testing/fakes/agent-runtime.ts";
import { holdingCollection, startAndWait } from "../../testing/locks.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { testWorker } from "../../testing/worker.ts";
import { createCollection, linkCollection, setCollectionItems, unlinkCollection } from "../library/index.ts";
import { listRoomEvents } from "../rooms/index.ts";
import { beginGeneration } from "./begin-generation.ts";
import { changeRunState } from "./change-run-state.ts";
import { endCancelledRun } from "./end-cancelled-run.ts";
import { endRunWithoutReply } from "./end-run-without-reply.ts";
import { generateRunReply } from "./generate-run-reply.ts";
import { listGateDecisions } from "./list-gate-decisions.ts";
import { postRunReply } from "./post-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";

// #308, G4 of the Room Output Gate: each citation of a reply is checked, at the post and under the Room's lock, against
// the slices the Room has now; a reply citing a document outside them is not posted, and the run generates it again.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };

/**
 * Ada's Room with Atlas, its run working, and the Collection Product of two pages of the Acme Notion, each chosen as a
 * node: the launch plan and the roadmap.
 */
async function adaAsked(deps: TestDeps) {
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada, "@Atlas when do we ship?");
  const dataSourceId = deps.libraryIndex.addDataSource(owner.workspaceId, { name: "Acme Notion", kind: "notion" });
  for (const page of [
    { documentId: "page-launch-plan", title: "Launch plan", text: "We ship on Friday." },
    { documentId: "page-roadmap", title: "Roadmap", text: "We ship the beta in March." },
  ]) {
    deps.libraryIndex.addNode(dataSourceId, { id: page.documentId, title: page.title, kind: "page" });
    deps.libraryIndex.addDocument(dataSourceId, page);
  }
  const created = await createCollection(deps, owner, {
    name: "Product",
    items: [
      { dataSourceId, nodeId: "page-launch-plan" },
      { dataSourceId, nodeId: "page-roadmap" },
    ],
  });
  if (!created.ok) throw new Error(created.error.code);
  const collectionId = created.value.id;
  const linked = await linkCollection(deps, owner, { roomId, eventId: randomUUID(), collectionId });
  if (!linked.ok) throw new Error(linked.error.code);
  const [queued] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!queued) throw new Error("no run was queued");
  const working = await changeRunState(deps, owner, { runId: queued.runId, status: "working" });
  if (!working.ok) throw new Error(working.error.code);
  return { owner, roomId, runId: queued.runId, collectionId, dataSourceId };
}

const refOf = (output: string, title: string) => new RegExp(`ref="([^"]+)" title="${title}"`).exec(output)?.[1];

/**
 * A generation of the run, begun by G0, whose model searches and cites the chunk titled `title`; `redo`, the redo it
 * begins, as the workflow tells it.
 */
async function generationCiting(
  deps: TestDeps,
  owner: AuthContext,
  runId: string,
  title: string | string[],
  redo?: { count: number; reason: "permissions_changed" | "citation_outside_room" },
) {
  const begun = await beginGeneration(deps, owner, { runId, ...(redo && { redo }) });
  if (!begun.ok) throw new Error(begun.error.code);
  const titles = typeof title === "string" ? [title] : title;
  const agentRuntime = new FakeAgentRuntime().willCallTool(
    "search_library",
    { query: "when do we ship" },
    (output) => `It ships then, zebracanary${titles.map((cited) => ` :cite[${refOf(output, cited)}]`).join("")}.`,
  );
  const generated = await generateRunReply({ ...deps, agentRuntime }, owner, {
    runId,
    contextTokens: 1000,
    runWait: { pollMs: 2_000, maxMs: 600_000 },
    searchTopK: { fallback: 8, byModel: {} },
    signal: new AbortController().signal,
    limits: { maxSteps: 64, maxActiveMs: 1_800_000, maxCostMicroUsd: 5_000_000 },
    spent: { steps: 0, activeMs: 0, costMicroUsd: 0 },
    onSpent: () => undefined,
    unknownUsageCalls: 0,
    onProgress: () => undefined,
  });
  if (!generated.ok || generated.value.kind !== "finished") throw new Error("the reply did not finish");
  const { text, sources = [] } = generated.value;
  return {
    text,
    sources: sources.map((source) => {
      if (source.sourceKind === "room_memory") throw new Error("Expected a library citation");
      return source;
    }),
    permissionsVersion: begun.value.permissionsVersion,
  };
}

/** The texts of the agents' messages in the Room, as `reader` sees them. */
async function agentTexts(deps: TestDeps, reader: AuthContext, roomId: string): Promise<string[]> {
  const log = await listRoomEvents(deps, reader, { roomId, limit: 50 });
  if (!log.ok) throw new Error(log.error.code);
  return log.value.events.flatMap((event) =>
    event.type === "message.posted" && event.author.type === "agent" ? [event.payload.text] : [],
  );
}

// fails if: G4 is missing from the post, and a reply citing a page taken out of the Room's Collection after the search
// enters the Room, though the Room's permissions version did not move
it("a reply citing a document taken out of the Collection after the search is not posted, and the run is redone", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId, collectionId, dataSourceId } = await adaAsked(deps);
  const reply = await generationCiting(deps, owner, runId, "Launch plan");
  const taken = await setCollectionItems(deps, owner, collectionId, [{ dataSourceId, nodeId: "page-roadmap" }]);
  if (!taken.ok) throw new Error(taken.error.code);

  const posted = await postRunReply(deps, owner, { runId, ...reply });

  expect(posted).toEqual({ ok: false, error: { code: "citation_outside_room" } });
  expect(await agentTexts(deps, owner, roomId)).toEqual([]);
});

// fails if: G4 checks only the first document the reply cites, and a later citation of a page taken out of the
// Collection enters the Room behind a first one the Room still has
it("a reply whose first citation is inside the Room's slices and a later one outside is not posted", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId, collectionId, dataSourceId } = await adaAsked(deps);
  const reply = await generationCiting(deps, owner, runId, ["Launch plan", "Roadmap"]);
  // The first source the run kept stays in the Collection, whichever order the search gave them; the other leaves.
  const [first, later] = reply.sources;
  if (!first || !later) throw new Error("the reply did not cite both pages");
  const taken = await setCollectionItems(deps, owner, collectionId, [{ dataSourceId, nodeId: first.documentId }]);
  if (!taken.ok) throw new Error(taken.error.code);

  const posted = await postRunReply(deps, owner, { runId, ...reply });

  expect([first.documentId, later.documentId].sort()).toEqual(["page-launch-plan", "page-roadmap"]);
  expect(posted).toEqual({ ok: false, error: { code: "citation_outside_room" } });
  expect(await agentTexts(deps, owner, roomId)).toEqual([]);
});

// fails if: G4 cannot confirm a citation of a page chosen as a node, because the source lost the parents the Core
// returned on its way from the search to the post, and holds back every such reply
it("a reply whose citations are all inside the Room's slices is posted", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId } = await adaAsked(deps);
  const reply = await generationCiting(deps, owner, runId, "Launch plan");

  const posted = await postRunReply(deps, owner, { runId, ...reply });

  expect(posted).toEqual({
    ok: true,
    value: { outcome: "posted", resent: false, citations: { cited: 1, dropped: 0 } },
  });
  expect(await agentTexts(deps, owner, roomId)).toEqual(["It ships then, zebracanary :cite[1]."]);
});

// fails if: the parents a source carries to the post for G4 are written into the citation of the Room's event, where
// the readers drop them unseen
it("the citation written in the Room's event does not carry the document's parents", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId } = await adaAsked(deps);
  const reply = await generationCiting(deps, owner, runId, "Launch plan");
  await postRunReply(deps, owner, { runId, ...reply });

  const { rows } = await testWorker().db.$client.query(
    "select payload from room_event where workspace_id = $1 and room_id = $2 and author_type = 'agent'",
    [owner.workspaceId, roomId],
  );

  expect(reply.sources.map((source) => source.parents)).toEqual([["page-launch-plan"]]);
  expect(
    rows.map((row: { payload: { citations: object[] } }) =>
      row.payload.citations.map((citation) => Object.keys(citation).sort()),
    ),
  ).toEqual([[["dataSourceId", "documentId", "fileId", "number", "snippet", "sourceKind", "sourceUrl", "title"]]]);
});

// fails if: G4 reads the Room's slices without holding its Collections, and a change of their items still in flight
// lands after the count and before the post commits: the reply enters citing a page the Room no longer has
it("a post queued behind a change of the Collection's items reads the items it left, and is redone", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId, collectionId, dataSourceId } = await adaAsked(deps);
  const reply = await generationCiting(deps, owner, runId, "Launch plan");

  const [taken, posted] = await holdingCollection(collectionId, async () => {
    const change = await startAndWait(1, () =>
      setCollectionItems(deps, owner, collectionId, [{ dataSourceId, nodeId: "page-roadmap" }]),
    );
    const post = await startAndWait(2, () => postRunReply(deps, owner, { runId, ...reply }));
    return [change.pending, post.pending] as const;
  }).then((pending) => Promise.all(pending));

  expect(taken).toEqual({ ok: true, value: { items: 1 } });
  expect(posted).toEqual({ ok: false, error: { code: "citation_outside_room" } });
  expect(await agentTexts(deps, owner, roomId)).toEqual([]);
});

// fails if: the text a cancelled run had written enters the Room citing a page the Room no longer has
it("the partial text of a cancelled run citing a document taken out of the Collection is not posted", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId, collectionId, dataSourceId } = await adaAsked(deps);
  const reply = await generationCiting(deps, owner, runId, "Launch plan");
  const taken = await setCollectionItems(deps, owner, collectionId, [{ dataSourceId, nodeId: "page-roadmap" }]);
  if (!taken.ok) throw new Error(taken.error.code);

  const ended = await endCancelledRun(deps, owner, { runId, ...reply });

  expect(ended).toEqual({ ok: true, value: { outcome: "nothing_posted", resent: false } });
  expect(await agentTexts(deps, owner, roomId)).toEqual([]);
  expect(await listGateDecisions(deps, owner, { runId })).toEqual([
    { type: "gate.held", redoCount: null, reason: "citation_outside_room" },
  ]);
});

/** Every column of the workspace's entries in the log of audit, as Postgres keeps them. */
async function auditRows(workspaceId: string): Promise<string> {
  const { rows } = await testWorker().db.$client.query(
    "select row_to_json(entry)::text as row from audit_entry entry where workspace_id = $1",
    [workspaceId],
  );
  return rows.map((row: { row: string }) => row.row).join("\n");
}

// fails if: the post that releases a reply leaves no gate.released, writes it again when repeated, or writes the
// reply's text into the log of audit
it("a reply posted through the gate records gate.released once, without its text", async () => {
  const deps = makeTestDeps();
  const { owner, runId } = await adaAsked(deps);
  const reply = await generationCiting(deps, owner, runId, "Launch plan");

  await postRunReply(deps, owner, { runId, ...reply });
  const repeated = await postRunReply(deps, owner, { runId, ...reply });

  expect(repeated).toEqual({ ok: true, value: { outcome: "posted", resent: true } });
  expect(await listGateDecisions(deps, owner, { runId })).toEqual([
    { type: "gate.released", redoCount: null, reason: null },
  ]);
  const rows = await auditRows(owner.workspaceId);
  expect(rows).toContain(runId);
  expect(rows).not.toContain("zebracanary");
});

// fails if: a redo leaves no gate.redone with its number and reason, a repeated begin writes it twice, the run that ran
// out of redos ends without held_by_gate and gate.held, or a log line of the gate misses its ids or carries the reply
it("each redo records gate.redone with its reason, and running out of redos ends held_by_gate with gate.held", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId, collectionId, dataSourceId } = await adaAsked(deps);
  const first = await generationCiting(deps, owner, runId, "Launch plan");
  const taken = await setCollectionItems(deps, owner, collectionId, [{ dataSourceId, nodeId: "page-roadmap" }]);
  if (!taken.ok) throw new Error(taken.error.code);
  const refused = await postRunReply(deps, owner, { runId, ...first });
  const redo = { count: 1, reason: "citation_outside_room" } as const;
  await beginGeneration(deps, owner, { runId, redo });
  const second = await generationCiting(deps, owner, runId, "Roadmap", redo);
  const unlinked = await unlinkCollection(deps, owner, { roomId, eventId: randomUUID(), collectionId });
  if (!unlinked.ok) throw new Error(unlinked.error.code);
  const refusedAgain = await postRunReply(deps, owner, { runId, ...second });
  await beginGeneration(deps, owner, { runId, redo: { count: 2, reason: "permissions_changed" } });

  const ended = await endRunWithoutReply(deps, owner, { runId, outcome: "held_by_gate" });
  const endedAgain = await endRunWithoutReply(deps, owner, { runId, outcome: "held_by_gate" });

  expect([refused, refusedAgain]).toEqual([
    { ok: false, error: { code: "citation_outside_room" } },
    { ok: false, error: { code: "permissions_changed" } },
  ]);
  expect(ended).toEqual({ ok: true, value: { outcome: "held_by_gate", resent: false } });
  expect(endedAgain).toEqual({ ok: true, value: { outcome: "held_by_gate", resent: true } });
  expect(await listGateDecisions(deps, owner, { runId })).toEqual([
    { type: "gate.redone", redoCount: 1, reason: "citation_outside_room" },
    { type: "gate.redone", redoCount: 2, reason: "permissions_changed" },
    { type: "gate.held", redoCount: null, reason: "citation_outside_room" },
  ]);
  expect(await auditRows(owner.workspaceId)).not.toContain("zebracanary");
  expect(deps.logger.lines.filter((line) => line.msg === "run redone after a citation outside the Room")).toEqual([
    expect.objectContaining({ runId: `run_${runId}`, roomId: `room_${roomId}`, citedOutside: 1 }),
  ]);
  expect(deps.logger.lines.filter((line) => line.msg === "reply held by the gate")).toEqual([
    expect.objectContaining({ runId: `run_${runId}`, roomId: `room_${roomId}`, reason: "citation_outside_room" }),
  ]);
  expect(JSON.stringify(deps.logger.lines)).not.toContain("zebracanary");
});

// fails if: the run whose permissions kept changing through every redo ends without gate.held, or says the wrong reason
it("a run ending permissions_changed records gate.held for the change of permissions", async () => {
  const deps = makeTestDeps();
  const { owner, runId } = await adaAsked(deps);

  await endRunWithoutReply(deps, owner, { runId, outcome: "permissions_changed" });

  expect(await listGateDecisions(deps, owner, { runId })).toEqual([
    { type: "gate.held", redoCount: null, reason: "permissions_changed" },
  ]);
});

// fails if: the trigger that keeps the log of audit append-only lets the gate's entries be changed or deleted
it.each([
  "update audit_entry set reason = 'permissions_changed' where run_id = $1",
  "delete from audit_entry where run_id = $1",
])("the gate's entries refuse to change: %s", async (statement) => {
  const deps = makeTestDeps();
  const { owner, runId } = await adaAsked(deps);
  await postRunReply(deps, owner, { runId, ...(await generationCiting(deps, owner, runId, "Launch plan")) });

  await expect(testWorker().db.$client.query(statement, [runId])).rejects.toThrow(/audit_entry only receives inserts/);
  expect(await listGateDecisions(deps, owner, { runId })).toEqual([
    { type: "gate.released", redoCount: null, reason: null },
  ]);
});

// fails if: the gate's entries of one workspace are read from another
it("the gate's entries of a run are not read from another workspace", async () => {
  const deps = makeTestDeps();
  const { owner, runId } = await adaAsked(deps);
  await postRunReply(deps, owner, { runId, ...(await generationCiting(deps, owner, runId, "Launch plan")) });
  const other = await roomWithAgent(deps, { subject: "google-linus", email: "linus@globex.test", name: "Linus" });

  expect(await listGateDecisions(deps, other.owner, { runId })).toEqual([]);
  expect(await listGateDecisions(deps, owner, { runId })).toEqual([
    { type: "gate.released", redoCount: null, reason: null },
  ]);
});
