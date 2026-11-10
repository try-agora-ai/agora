import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { ToolTokens } from "../../ports/tool-tokens.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { type FakeLinearMcpServer, startFakeLinearMcpServer } from "../../testing/fake-linear-mcp-server.ts";
import { FakeAgentRuntime } from "../../testing/fakes/agent-runtime.ts";
import { FakeToolServer } from "../../testing/fakes/tool-server.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { ATLAS } from "../../testing/runs.ts";
import { askApproval, giveAtlasTools, linearTool, toolServerFor } from "../../testing/tools.ts";
import { createAgent } from "../agents/index.ts";
import { createCollection, createTool, linkCollection, setCollectionItems } from "../library/index.ts";
import { addRoomAgent, findPermissionsVersion, listRooms, postMessage } from "../rooms/index.ts";
import { beginGeneration } from "./begin-generation.ts";
import { changeRunState } from "./change-run-state.ts";
import { decideApproval } from "./decide-approval.ts";
import { executeAction } from "./execute-action.ts";
import { generateRunReply } from "./generate-run-reply.ts";
import { postRunReply } from "./post-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";
import { resumeAfterDecision } from "./resume-after-decision.ts";

// #755 (ADR-0082): a run searches, cites and uses Tools by what its own agent knows in the Room, never by what another
// agent of the Room brought.

type TestDeps = ReturnType<typeof makeTestDeps>;
type ToolDeps = Omit<TestDeps, "toolTokens"> & { toolTokens: ToolTokens };

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const TOKEN = "lin_api_dedicated-account";

let linear: FakeLinearMcpServer | undefined;
afterEach(async () => {
  await linear?.close();
  linear = undefined;
});

async function collectionOf(deps: TestDeps, owner: AuthContext, name: string, dataSourceId: string, nodeId: string) {
  const created = await createCollection(deps, owner, { name, items: [{ dataSourceId, nodeId }] });
  if (!created.ok) throw new Error(created.error.code);
  return created.value.id;
}

/**
 * Ada's default Room with Atlas, which knows Launch (the launch plan), and Scout, which knows Roadmap (the roadmap):
 * two pages of the Acme Notion, each agent bringing its own Collection into the Room.
 */
async function twoAgents(deps: TestDeps) {
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  const [room] = await listRooms(deps, owner);
  if (!room) throw new Error("the workspace has no default Room");
  const dataSourceId = deps.libraryIndex.addDataSource(owner.workspaceId, { name: "Acme Notion", kind: "notion" });
  for (const page of [
    { documentId: "page-launch-plan", title: "Launch plan", text: "We ship on Friday." },
    { documentId: "page-roadmap", title: "Roadmap", text: "We ship the beta in March." },
  ]) {
    deps.libraryIndex.addNode(dataSourceId, { id: page.documentId, title: page.title, kind: "page" });
    deps.libraryIndex.addDocument(dataSourceId, page);
  }
  const launch = await collectionOf(deps, owner, "Launch", dataSourceId, "page-launch-plan");
  const roadmap = await collectionOf(deps, owner, "Roadmap", dataSourceId, "page-roadmap");
  const agentKnowing = async (name: string, collectionId: string) => {
    const created = await createAgent(deps, owner, {
      ...ATLAS,
      name,
      instructions: `You are ${name}.`,
      collectionIds: [collectionId],
    });
    if (!created.ok) throw new Error(created.error.code);
    const added = await addRoomAgent(deps, owner, {
      roomId: room.id,
      eventId: randomUUID(),
      agentId: created.value.id,
    });
    if (!added.ok) throw new Error(added.error.code);
    return created.value.id;
  };
  const atlas = await agentKnowing("Atlas", launch);
  const scout = await agentKnowing("Scout", roadmap);
  return { owner, roomId: room.id, dataSourceId, launch, roadmap, atlas, scout };
}

/** A run of `agentId` for a new message of Ada's, working. */
async function runOf(deps: TestDeps, owner: AuthContext, roomId: string, agentId: string) {
  const posted = await postMessage(deps, owner, { roomId, eventId: randomUUID(), text: "When do we ship?" });
  if (!posted.ok) throw new Error(posted.error.code);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: posted.value.event.seq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  const working = await changeRunState(deps, owner, { runId: run.runId, status: "working" });
  if (!working.ok) throw new Error(working.error.code);
  return run.runId;
}

/** A generation of the run, begun by G0, as the workflow runs it. */
async function generate(deps: TestDeps | ToolDeps, agentRuntime: FakeAgentRuntime, owner: AuthContext, runId: string) {
  const begun = await beginGeneration(deps, owner, { runId });
  if (!begun.ok) throw new Error(begun.error.code);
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
  return { text, sources, permissionsVersion: begun.value.permissionsVersion };
}

const titlesIn = (output: string) => [...output.matchAll(/title="([^"]+)"/g)].map((match) => match[1] ?? "");

// fails if: a run's search returns a chunk of a Collection another agent of the Room brought, or misses its own
it("each agent's search finds what it knows, never what the other agent of the Room brought", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, atlas, scout } = await twoAgents(deps);
  const found: Record<string, string[]> = {};
  for (const [name, agentId] of [
    ["Atlas", atlas],
    ["Scout", scout],
  ] as const) {
    const runId = await runOf(deps, owner, roomId, agentId);
    const runtime = new FakeAgentRuntime().willCallTool("search_library", { query: "when do we ship" }, (output) => {
      found[name] = titlesIn(output);
      return "Soon.";
    });
    await generate(deps, runtime, owner, runId);
  }

  expect(found).toEqual({ Atlas: ["Launch plan"], Scout: ["Roadmap"] });
});

// fails if: G4 accepts a citation of a document only another agent's Collection covers, as the Room's slices do
it("a reply citing a document only another agent's Collection covers is not posted, and the run is redone (G4)", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, dataSourceId, atlas } = await twoAgents(deps);
  // An admin's link, which every agent searches until the knowledge is the agents' alone (K6): both pages.
  const product = await createCollection(deps, owner, {
    name: "Product",
    items: [
      { dataSourceId, nodeId: "page-launch-plan" },
      { dataSourceId, nodeId: "page-roadmap" },
    ],
  });
  if (!product.ok) throw new Error(product.error.code);
  const linked = await linkCollection(deps, owner, { roomId, eventId: randomUUID(), collectionId: product.value.id });
  if (!linked.ok) throw new Error(linked.error.code);
  const runId = await runOf(deps, owner, roomId, atlas);
  const runtime = new FakeAgentRuntime().willCallTool("search_library", { query: "when do we ship" }, (output) => {
    const ref = /ref="([^"]+)" title="Roadmap"/.exec(output)?.[1];
    return `In March :cite[${ref}].`;
  });
  const reply = await generate(deps, runtime, owner, runId);
  // The admin's link no longer covers the roadmap: only Scout's Collection does, which Atlas does not know.
  const narrowed = await setCollectionItems(deps, owner, product.value.id, [
    { dataSourceId, nodeId: "page-launch-plan" },
  ]);
  if (!narrowed.ok) throw new Error(narrowed.error.code);

  const posted = await postRunReply(deps, owner, { runId, ...reply });

  expect(posted).toEqual({ ok: false, error: { code: "citation_outside_room" } });
});

// fails if: a Tool for a Collection of another agent of the Room reaches the agent, or one for its own does not
it("an agent is offered a Tool for a Collection it knows, and not one for a Collection another agent brought", async () => {
  linear = await startFakeLinearMcpServer(TOKEN);
  const deps = makeTestDeps({ toolServer: toolServerFor(linear) });
  const { owner, roomId, launch, roadmap, atlas } = await twoAgents(deps);
  const ours = await linearTool(deps, owner, linear, { token: TOKEN, name: "Ours", audienceCollectionId: launch });
  const theirs = await linearTool(deps, owner, linear, { token: TOKEN, name: "Theirs", audienceCollectionId: roadmap });
  await giveAtlasTools(deps, owner, atlas, [ours, theirs]);
  const runId = await runOf(deps, owner, roomId, atlas);
  const runtime = new FakeAgentRuntime().willReply("Nothing.");

  await generate(deps, runtime, owner, runId);

  expect(runtime.toolsOffered).toEqual([
    ["search_library", "ours__create_issue", "ours__get_issue", "ours__list_issues", "wait_for_run"],
  ]);
});

// fails if: the reply of another agent of the Room stops reaching an agent's context, though only its search is cut
it("an agent's context still holds the other agent's reply in the Room (G1)", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, atlas, scout } = await twoAgents(deps);
  const scoutRun = await runOf(deps, owner, roomId, scout);
  const scoutReply = await generate(
    deps,
    new FakeAgentRuntime().willReply("The beta ships in March."),
    owner,
    scoutRun,
  );
  const posted = await postRunReply(deps, owner, { runId: scoutRun, ...scoutReply });
  if (!posted.ok) throw new Error(posted.error.code);
  const atlasRun = await runOf(deps, owner, roomId, atlas);
  const runtime = new FakeAgentRuntime().willReply("Friday.");

  await generate(deps, runtime, owner, atlasRun);

  expect(runtime.calls[0]?.messages.some((message) => message.includes("The beta ships in March."))).toBe(true);
});

// fails if: an approved write is done with another Tool the agent may use in the Room than the one it was approved for
it("an approved write is done with the Tool it was approved for, the second of the agent's two", async () => {
  const toolServer = new FakeToolServer();
  const servers = { First: "https://mcp.first.test/mcp", Second: "https://mcp.second.test/mcp" };
  for (const [name, url] of Object.entries(servers)) {
    toolServer.serve(url, "token", [
      { name: "create_issue", description: null, inputSchema: { type: "object" }, readOnlyHint: false },
    ]);
    toolServer.willAnswer(url, "create_issue", { text: `${name} made it`, isError: false });
  }
  // A clock that moves, so the First Tool is created, and listed, before the Second.
  let now = new Date("2026-11-01T10:00:00.000Z").getTime();
  const clock = {
    now: () => {
      now += 1_000;
      return new Date(now);
    },
  };
  const deps = makeTestDeps({ toolServer, clock });
  const { owner, roomId, launch, atlas } = await twoAgents(deps);
  const toolIds: string[] = [];
  for (const [name, serverUrl] of Object.entries(servers)) {
    const created = await createTool(deps, owner, {
      name,
      serverUrl,
      token: "token",
      accountName: "agora-bot@acme.test",
      audienceCollectionId: launch,
    });
    if (!created.ok) throw new Error(created.error.code);
    toolIds.push(created.value.id);
  }
  await giveAtlasTools(deps, owner, atlas, toolIds);
  const asked = await postMessage(deps, owner, { roomId, eventId: randomUUID(), text: "File it." });
  if (!asked.ok) throw new Error(asked.error.code);
  const { runId, approvalId } = await askApproval(deps, owner, {
    roomId,
    agentId: atlas,
    triggerSeq: asked.value.event.seq,
    toolId: toolIds[1] ?? "",
    args: { title: "Ship" },
  });
  await decideApproval(deps, owner, { roomId, approvalId, eventId: randomUUID(), decision: "approve" });
  await resumeAfterDecision(deps, owner, { runId, approvalId });
  const permissionsVersion = (await findPermissionsVersion(deps.db, owner, roomId)) ?? 0;

  const acted = await executeAction(deps, owner, { runId, approvalId, permissionsVersion });

  expect(acted.ok && acted.value.result).toContain("Second made it");
});

// fails if: an approved write of a Tool whose audience is only another agent's Collection runs in the agent's run (N1 of
// the review of #755)
it("an approved write of a Tool for another agent's Collection is not done in the agent's run", async () => {
  const toolServer = new FakeToolServer();
  const url = "https://mcp.theirs.test/mcp";
  toolServer.serve(url, "token", [
    { name: "create_issue", description: null, inputSchema: { type: "object" }, readOnlyHint: false },
  ]);
  toolServer.willAnswer(url, "create_issue", { text: "Done", isError: false });
  const deps = makeTestDeps({ toolServer });
  const { owner, roomId, roadmap, atlas } = await twoAgents(deps);
  const created = await createTool(deps, owner, {
    name: "Theirs",
    serverUrl: url,
    token: "token",
    accountName: "agora-bot@acme.test",
    audienceCollectionId: roadmap,
  });
  if (!created.ok) throw new Error(created.error.code);
  await giveAtlasTools(deps, owner, atlas, [created.value.id]);
  const asked = await postMessage(deps, owner, { roomId, eventId: randomUUID(), text: "File it." });
  if (!asked.ok) throw new Error(asked.error.code);
  const { runId, approvalId } = await askApproval(deps, owner, {
    roomId,
    agentId: atlas,
    triggerSeq: asked.value.event.seq,
    toolId: created.value.id,
    args: { title: "Ship" },
  });
  await decideApproval(deps, owner, { roomId, approvalId, eventId: randomUUID(), decision: "approve" });
  await resumeAfterDecision(deps, owner, { runId, approvalId });
  const permissionsVersion = (await findPermissionsVersion(deps.db, owner, roomId)) ?? 0;

  const acted = await executeAction(deps, owner, { runId, approvalId, permissionsVersion });

  expect(acted.ok && acted.value.result).toBe("This action is no longer allowed in this Room: it was not done.");
  expect(toolServer.requests.filter((request) => request.kind === "call")).toEqual([]);
});
