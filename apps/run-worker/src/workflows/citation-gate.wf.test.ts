import { randomUUID } from "node:crypto";
import { agentQueueWorkflowId, type RunRequest, runWorkflowId } from "@agora/contracts";
import {
  type AuthContext,
  createCollection,
  createTemporalRunLauncher,
  linkCollection,
  listGateDecisions,
  listRoomEvents,
  listRunsNeedingAttention,
  queueRuns,
  setCollectionItems,
  unlinkCollection,
} from "@agora/domain";
import { FakeAgentRuntime, makeTestDeps, roomWithAgent } from "@agora/domain/testing";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { afterAll, beforeAll, expect, it } from "vitest";
import { runWorkerFor, startTemporal } from "../testing/temporal.ts";

// #308: G4 at the post of the run's workflow. A reply citing a document the Room's slices no longer cover is not
// posted, and the run generates it again within the redos of #305; each decision goes to the log of audit. Against
// Temporal's development server, with a faked model and a faked Core.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };

let env: TestWorkflowEnvironment;
let launcher: ReturnType<typeof createTemporalRunLauncher>;
beforeAll(async () => {
  env = await startTemporal();
  launcher = createTemporalRunLauncher({ address: env.address, namespace: env.namespace ?? "default" });
});
afterAll(async () => {
  await launcher?.close();
  await env?.teardown();
});

/**
 * Ada's Room with Atlas, the Collection Product of two pages of the Acme Notion, each chosen as a node (the launch plan
 * and the roadmap), a run queued for her request, and what the run's request carries.
 */
async function queuedRun(deps: TestDeps) {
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
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  const request: RunRequest = {
    runId: run.runId,
    roomId,
    agentId,
    workspaceId: owner.workspaceId,
    requestedBy: owner.userId,
    role: owner.role,
  };
  return { request, owner, collectionId, dataSourceId };
}

/** Sets the Collection's items to the pages `nodeIds`. */
async function chooseItems(deps: TestDeps, owner: AuthContext, collection: Collection, nodeIds: string[]) {
  const items = nodeIds.map((nodeId) => ({ dataSourceId: collection.dataSourceId, nodeId }));
  const set = await setCollectionItems(deps, owner, collection.collectionId, items);
  if (!set.ok) throw new Error(set.error.code);
}

type Collection = { collectionId: string; dataSourceId: string };

const refOf = (output: string, title: string) => new RegExp(`ref="([^"]+)" title="${title}"`).exec(output)?.[1];

/** A generation whose model searches and cites the chunk titled `title`; `after` runs once the search answered. */
function citing(
  runtime: FakeAgentRuntime,
  title: string,
  hooks: { before?: () => Promise<void>; after?: () => Promise<void> } = {},
) {
  return runtime.willCallTools(
    [{ tool: "search_library", args: { query: "when do we ship" }, ...hooks }],
    ([output]) => `It ships then :cite[${refOf(output ?? "", title)}].`,
  );
}

/** The texts of the agents' messages in the Room, in the log's order. */
async function agentTexts(deps: TestDeps, owner: AuthContext, roomId: string): Promise<string[]> {
  const log = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  if (!log.ok) throw new Error(log.error.code);
  return log.value.events.flatMap((event) =>
    event.type === "message.posted" && event.author.type === "agent" ? [event.payload.text] : [],
  );
}

/** Runs `request` on a worker with `runtime` until its workflow ends, and returns how it ended. */
async function runToEnd(deps: TestDeps, runtime: FakeAgentRuntime, request: RunRequest) {
  const worker = await runWorkerFor(env, runtime, { deps });
  return worker.runUntil(async () => {
    await launcher.launch(request);
    await env.client.workflow.getHandle(agentQueueWorkflowId(request.roomId, request.agentId)).result();
    return env.client.workflow.getHandle(runWorkflowId(request.runId)).result();
  });
}

// fails if: the run's post skips G4, so the reply citing the launch plan, taken out of the Collection while the model
// wrote, is posted; or the redo and the release are not in the log of audit
it("a reply citing a page taken out of the Collection after the search is redone, and the redone reply is posted", async () => {
  const deps = makeTestDeps();
  const { request, owner, ...collection } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime();
  citing(runtime, "Launch plan", { after: () => chooseItems(deps, owner, collection, ["page-roadmap"]) });
  citing(runtime, "Roadmap");

  const end = await runToEnd(deps, runtime, request);

  expect(end).toEqual({ outcome: "posted" });
  expect(runtime.calls).toHaveLength(2);
  expect(await agentTexts(deps, owner, request.roomId)).toEqual(["It ships then :cite[1]."]);
  expect(await listGateDecisions(deps, owner, { runId: request.runId })).toEqual([
    { type: "gate.redone", redoCount: 1, reason: "citation_outside_room" },
    { type: "gate.released", redoCount: null, reason: null },
  ]);
});

// fails if: the run redoes without end, posts the last reply, ends with another outcome than held_by_gate, or leaves
// out the hold and the Room's line of a run that could not respond
it("a reply citing outside the Room at every post uses up the redos: the run fails held_by_gate and posts nothing", async () => {
  const deps = makeTestDeps();
  const { request, owner, ...collection } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime();
  for (let generation = 0; generation < 3; generation++) {
    citing(runtime, "Launch plan", {
      before: () => chooseItems(deps, owner, collection, ["page-launch-plan", "page-roadmap"]),
      after: () => chooseItems(deps, owner, collection, ["page-roadmap"]),
    });
  }

  const end = await runToEnd(deps, runtime, request);

  expect(end).toEqual({ outcome: "held_by_gate" });
  expect(runtime.calls).toHaveLength(3);
  expect(await agentTexts(deps, owner, request.roomId)).toEqual([]);
  expect(await listGateDecisions(deps, owner, { runId: request.runId })).toEqual([
    { type: "gate.redone", redoCount: 1, reason: "citation_outside_room" },
    { type: "gate.redone", redoCount: 2, reason: "citation_outside_room" },
    { type: "gate.held", redoCount: null, reason: "citation_outside_room" },
  ]);
  const lines = await listRunsNeedingAttention(deps, owner, { roomId: request.roomId });
  expect(lines.ok && lines.value.map(({ runId, status }) => ({ runId, status }))).toEqual([
    { runId: request.runId, status: "failed" },
  ]);
});

// fails if: a redo for a change of the Room's permissions, seen before a tool or at the post, leaves no gate.redone,
// or the run that ran out of them ends without gate.held
it("the redos for changes of the Room's permissions are recorded with their reason, and so is the hold", async () => {
  const deps = makeTestDeps();
  const { request, owner } = await queuedRun(deps);
  const extra = await createCollection(deps, owner, { name: "Extra", items: [] });
  if (!extra.ok) throw new Error(extra.error.code);
  const change = (link: boolean) => async () => {
    const changed = await (link ? linkCollection : unlinkCollection)(deps, owner, {
      roomId: request.roomId,
      eventId: randomUUID(),
      collectionId: extra.value.id,
    });
    if (!changed.ok) throw new Error(changed.error.code);
  };
  const runtime = new FakeAgentRuntime();
  // Before the tool of the first generation, then after the tools of the second and the third: at their posts.
  citing(runtime, "Launch plan", { before: change(true) });
  citing(runtime, "Launch plan", { after: change(false) });
  citing(runtime, "Launch plan", { after: change(true) });

  const end = await runToEnd(deps, runtime, request);

  expect(end).toEqual({ outcome: "permissions_changed" });
  expect(runtime.calls).toHaveLength(3);
  expect(await listGateDecisions(deps, owner, { runId: request.runId })).toEqual([
    { type: "gate.redone", redoCount: 1, reason: "permissions_changed" },
    { type: "gate.redone", redoCount: 2, reason: "permissions_changed" },
    { type: "gate.held", redoCount: null, reason: "permissions_changed" },
  ]);
});
