import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeAgentRuntime } from "../../testing/fakes/agent-runtime.ts";
import { FakeToolServer } from "../../testing/fakes/tool-server.ts";
import { joinRoom, leaveRoom } from "../../testing/join-room.ts";
import { holdingAgent, holdingRoom, startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { ATLAS, memberOfRoom, roomWithAgent } from "../../testing/runs.ts";
import { giveAtlasTools } from "../../testing/tools.ts";
import { createAgent } from "../agents/index.ts";
import { enableWorkspaceFeature } from "../identity/index.ts";
import {
  changeToolAudience,
  classifyToolOperations,
  createCollection,
  createTool,
  decideToolRequest,
  listPendingToolRequests,
  listRoomToolRequests,
  requestToolForAgent,
  retireTool,
  setGovernance,
} from "../library/index.ts";
import { addRoomAgent, listRoomEvents, postMessage } from "../rooms/index.ts";
import { beginGeneration } from "./begin-generation.ts";
import { changeRunState } from "./change-run-state.ts";
import { generateRunReply } from "./generate-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";
import type { RunLimits } from "./run-budget.ts";
import { findRun } from "./runs.repo.ts";
import { runTools } from "./tool-gateway.ts";

// #1405: with the search of operations (ADR-0167), a run told of a Tool of the workspace its agent lacks asks the
// Owners for it (`request_tool`); an Owner accepts, which gives the agent a new version with it, or declines. The
// Room's log keeps only ids; the card is read by who may see it. The Tools' servers are faked in memory.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const cid = { subject: "google-cid", email: "cid@acme.test", name: "Cid" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };
const TOKEN = "lin_api_dedicated-account";
const LIMITS: RunLimits = { maxSteps: 64, maxActiveMs: 1_800_000, maxCostMicroUsd: 5_000_000 };
const REASON = "To open the pull request the Room asked for.";

/** `count` read operations, each with a description of its own. */
const operationsOf = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    name: `operation_${index + 1}`,
    description: `Do thing number ${index + 1}.`,
    readOnlyHint: true,
    inputSchema: { type: "object" },
  }));

async function toolWith(
  deps: TestDeps,
  server: FakeToolServer,
  owner: AuthContext,
  input: { name: string; url: string; count: number; audienceCollectionId?: string },
): Promise<string> {
  const operations = operationsOf(input.count);
  server.serve(input.url, TOKEN, operations);
  const created = await createTool(deps, owner, {
    name: input.name,
    serverUrl: input.url,
    token: TOKEN,
    accountName: "agora-bot@acme.test",
    audienceCollectionId: input.audienceCollectionId ?? null,
  });
  if (!created.ok) throw new Error(created.error.code);
  const classified = await classifyToolOperations(deps, owner, {
    toolId: created.value.id,
    operations: operations.map((each) => ({ name: each.name, access: "read" as const })),
  });
  if (!classified.ok) throw new Error(classified.error.code);
  return created.value.id;
}

/** Atlas in Ada's default Room with a Linear of 300 operations (so they are searched) and a GitHub it was not given. */
async function setUp() {
  const server = new FakeToolServer();
  const deps = makeTestDeps({ toolServer: server });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada, "@Atlas hello");
  const linearId = await toolWith(deps, server, owner, {
    name: "Linear",
    url: "https://mcp.linear.test/mcp",
    count: 300,
  });
  const githubId = await toolWith(deps, server, owner, {
    name: "GitHub",
    url: "https://mcp.github.test/mcp",
    count: 3,
  });
  // ADR-0168: a Tool connected is every active agent's; the editor leaves Atlas with Linear only.
  await giveAtlasTools(deps, owner, agentId, [linearId]);
  await enableWorkspaceFeature(deps, owner, "operation_search");
  return { deps, server, owner, roomId, agentId, githubId, linearId };
}

/** `person` asks in the Room; their run of Atlas works its first generation with `runtime`. */
async function generate(
  deps: TestDeps,
  person: AuthContext,
  roomId: string,
  agentId: string,
  runtime: FakeAgentRuntime,
) {
  const posted = await postMessage(deps, person, { roomId, eventId: randomUUID(), text: "Open the PR" });
  if (!posted.ok) throw new Error(posted.error.code);
  const [run] = await queueRuns(deps, person, { roomId, triggerSeq: posted.value.event.seq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  await changeRunState(deps, person, { runId: run.runId, status: "working" });
  const begun = await beginGeneration(deps, person, { runId: run.runId });
  if (!begun.ok) throw new Error(begun.error.code);
  const reply = await generateRunReply({ ...deps, agentRuntime: runtime }, person, {
    runId: run.runId,
    contextTokens: 1000,
    runWait: { pollMs: 2_000, maxMs: 600_000 },
    searchTopK: { fallback: 8, byModel: {} },
    signal: new AbortController().signal,
    limits: LIMITS,
    spent: { steps: 0, activeMs: 0, costMicroUsd: 0 },
    onSpent: () => undefined,
    unknownUsageCalls: 0,
    onProgress: () => undefined,
    pauseOnWrites: true,
  });
  return reply.ok && reply.value.kind === "finished" ? reply.value.text : `not finished: ${JSON.stringify(reply)}`;
}

/** The run searches "github", which names the Tool and loads `request_tool`, then asks for it. */
const searchAndAsk = (tool = "github_acme") =>
  new FakeAgentRuntime().willCallTools(
    [
      { tool: "find_operations", args: { query: "github" } },
      { tool: "request_tool", args: { tool, reason: REASON } },
    ],
    (outputs) => outputs.join("\n---\n"),
  );

/** The request_tool of a run of `person` in the Room, called directly: what a run that loaded it may call. */
async function requestToolOf(
  deps: TestDeps,
  person: AuthContext,
  roomId: string,
  agentId: string,
  options: { routine?: { id: string; name: string } } = {},
) {
  const posted = await postMessage(deps, person, {
    roomId,
    eventId: randomUUID(),
    text: "Open the PR",
    ...(options.routine && { routine: options.routine }),
  });
  if (!posted.ok) throw new Error(posted.error.code);
  const [run] = await queueRuns(deps, person, { roomId, triggerSeq: posted.value.event.seq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  const found = await findRun(deps.db, person, run.runId);
  if (!found) throw new Error("no run");
  const { tools } = await runTools(deps, person, {
    runId: run.runId,
    roomId,
    agentId,
    agentVersionId: found.agentVersionId,
    topK: 8,
    received: [],
    step: () => true,
    permissionsVersion: null,
    onPermissionsChanged: () => undefined,
    runWait: { pollMs: 2_000, maxMs: 600_000 },
    onProgress: () => undefined,
    byRoutine: options.routine !== undefined,
  });
  const tool = tools.find((each) => each.name === "request_tool");
  if (!tool || "inputSchema" in tool) throw new Error("no request_tool was offered");
  return (name: string) => tool.execute({ tool: name, reason: REASON }, new AbortController().signal);
}

async function eventTypes(deps: TestDeps, auth: AuthContext, roomId: string) {
  const listed = await listRoomEvents(deps, auth, { roomId, limit: 200 });
  if (!listed.ok) throw new Error(listed.error.code);
  return listed.value.events.map((event) => event.type).filter((type) => type.startsWith("tool_request."));
}

async function onlyRequest(deps: TestDeps, auth: AuthContext, roomId: string) {
  const listed = await listRoomToolRequests(deps, auth, roomId);
  if (!listed.ok) throw new Error(listed.error.code);
  const [request, ...rest] = listed.value.requests;
  if (!request || rest.length > 0) throw new Error(`${listed.value.requests.length} requests`);
  return request;
}

// fails if: the run cannot ask for the Tool the search named, the Owner's acceptance does not give it, or the request
// and the decision are not events of the Room
it("the agent asks for a Tool the search named, an Owner accepts, and the next run has it", async () => {
  const { deps, owner, roomId, agentId, githubId } = await setUp();
  const runtime = searchAndAsk();

  const text = await generate(deps, owner, roomId, agentId, runtime);

  expect(runtime.toolsLoaded).toEqual([["request_tool"]]);
  expect(text.split("\n---\n")).toEqual([
    "- The Tool GitHub (github_acme) is in the workspace but was not given to you: ask the Owners for it with request_tool, and tell who asked.",
    "Asked the Owners for GitHub: they decide on a card in the Room. You do not have it yet: tell who asked, and go on without it.",
  ]);
  const request = await onlyRequest(deps, owner, roomId);
  expect(request).toMatchObject({
    tool: { id: githubId, name: "GitHub" },
    agent: { id: agentId, name: "Atlas" },
    reason: REASON,
    status: "pending",
    decidedBy: null,
  });
  expect(await eventTypes(deps, owner, roomId)).toEqual(["tool_request.created"]);

  const decided = await decideToolRequest(deps, owner, { toolRequestId: request.id, decision: "accept" });

  expect(decided).toEqual({ ok: true, value: { status: "accepted" } });
  expect(await eventTypes(deps, owner, roomId)).toEqual(["tool_request.created", "tool_request.accepted"]);
  expect((await onlyRequest(deps, owner, roomId)).decidedBy).toEqual({ id: owner.userId, name: "Ada" });
  const next = new FakeAgentRuntime().willReply("Done.");
  await generate(deps, owner, roomId, agentId, next);
  expect(next.calls[0]?.systemPrompt).toContain("- github_acme: operation_1, operation_2, operation_3");
});

// fails if: a repeated request of the same agent for the same Tool makes another card
it("a repeated request for the same Tool makes no second card, and the agent hears it waits", async () => {
  const { deps, owner, roomId, agentId } = await setUp();
  await generate(deps, owner, roomId, agentId, searchAndAsk());
  const ask = await requestToolOf(deps, owner, roomId, agentId);

  const again = await ask("github_acme");

  expect(again).toEqual({
    content:
      "A request of yours for this Tool already waits for an Owner: nothing new was asked. Tell who asked, and go on without it.",
    resultCount: 0,
    outcome: "pending",
  });
  expect(await eventTypes(deps, owner, roomId)).toEqual(["tool_request.created"]);
});

// fails if: a declined request is asked again, or the agent is not told of the decline
it("after an Owner declines, the agent hears it when it asks again, and no card is made", async () => {
  const { deps, owner, roomId, agentId } = await setUp();
  await generate(deps, owner, roomId, agentId, searchAndAsk());
  const request = await onlyRequest(deps, owner, roomId);
  expect(await decideToolRequest(deps, owner, { toolRequestId: request.id, decision: "decline" })).toEqual({
    ok: true,
    value: { status: "declined" },
  });
  const ask = await requestToolOf(deps, owner, roomId, agentId);

  const again = await ask("github_acme");

  expect(again.outcome).toBe("declined");
  expect(again.content).toBe(
    "An Owner declined giving you this Tool: do not ask again. Tell who asked, and go on without it.",
  );
  expect(await eventTypes(deps, owner, roomId)).toEqual(["tool_request.created", "tool_request.declined"]);
  expect(await decideToolRequest(deps, owner, { toolRequestId: request.id, decision: "accept" })).toEqual({
    ok: false,
    error: { code: "tool_request_decided" },
  });
});

// fails if: anyone but an Owner decides, or a person of another workspace, or one who does not see the request,
// learns that it exists
it("a member does not decide, and another workspace, or a member who does not see the Tools, gets not found", async () => {
  const { deps, owner, roomId, agentId } = await setUp();
  const member = await memberOfRoom(deps, owner, roomId, bea);
  await generate(deps, owner, roomId, agentId, searchAndAsk());
  const request = await onlyRequest(deps, owner, roomId);
  const { auth: outsider } = await ownerOfNewWorkspace(deps, bob, "Globex");

  // Everyone creates agents in a new workspace, so the member sees the Tools, and the card.
  expect((await onlyRequest(deps, member, roomId)).reason).toBe(REASON);
  expect(await decideToolRequest(deps, member, { toolRequestId: request.id, decision: "accept" })).toEqual({
    ok: false,
    error: { code: "forbidden" },
  });
  expect(await decideToolRequest(deps, outsider, { toolRequestId: request.id, decision: "accept" })).toEqual({
    ok: false,
    error: { code: "tool_request_not_found" },
  });
  expect(await listRoomToolRequests(deps, outsider, roomId)).toEqual({ ok: false, error: { code: "room_not_found" } });
  expect(await listPendingToolRequests(deps, outsider)).toEqual({ ok: true, value: [] });
  expect(await listPendingToolRequests(deps, member)).toEqual({ ok: false, error: { code: "not_found" } });

  const governed = await setGovernance(deps, owner, { agentCreation: { rule: "owners", groupIds: [] } });
  if (!governed.ok) throw new Error(governed.error.code);
  expect(await listRoomToolRequests(deps, member, roomId)).toEqual({
    ok: true,
    value: { requests: [], canDecide: false },
  });
  expect(await decideToolRequest(deps, member, { toolRequestId: request.id, decision: "decline" })).toEqual({
    ok: false,
    error: { code: "tool_request_not_found" },
  });
  expect((await onlyRequest(deps, owner, roomId)).status).toBe("pending");
  expect(await eventTypes(deps, owner, roomId)).toEqual(["tool_request.created"]);
});

// fails if: the run asks for a Tool the search may not name: of a Collection's audience, in a Room with a person who
// does not see the Tools, or in a run a Routine asked for
it.each([
  ["a Tool for a Collection, another audience of the same workspace", "collection"],
  ["a Room with a person who does not see the workspace's Tools", "member"],
  ["a run a Routine asked for", "routine"],
] as const)("nothing is asked for %s", async (_, kind) => {
  const { deps, server, owner, roomId, agentId } = await setUp();
  let name = "github_acme";
  if (kind === "collection") {
    const hr = await createCollection(deps, owner, { name: "HR", items: [] });
    if (!hr.ok) throw new Error(hr.error.code);
    name = "payroll_acme";
    await toolWith(deps, server, owner, {
      name: "Payroll",
      url: "https://mcp.payroll.test/mcp",
      count: 2,
      audienceCollectionId: hr.value.id,
    });
  }
  if (kind === "member") {
    const governed = await setGovernance(deps, owner, { agentCreation: { rule: "owners", groupIds: [] } });
    if (!governed.ok) throw new Error(governed.error.code);
    await memberOfRoom(deps, owner, roomId, cid);
  }
  const ask = await requestToolOf(deps, owner, roomId, agentId, {
    ...(kind === "routine" && { routine: { id: randomUUID(), name: "Daily" } }),
  });

  const asked = await ask(name);

  expect(asked).toEqual({
    content: "No Tool you may ask for is named so: nothing was asked.",
    resultCount: 0,
    outcome: "not_available",
  });
  expect(await eventTypes(deps, owner, roomId)).toEqual([]);
});

// fails if: an acceptance gives a Tool retired since the request
it("a Tool retired since the request is not given, and the request stays pending", async () => {
  const { deps, owner, roomId, agentId, githubId } = await setUp();
  await generate(deps, owner, roomId, agentId, searchAndAsk());
  const request = await onlyRequest(deps, owner, roomId);
  const retired = await retireTool(deps, owner, { toolId: githubId });
  if (!retired.ok) throw new Error(retired.error.code);

  const decided = await decideToolRequest(deps, owner, { toolRequestId: request.id, decision: "accept" });

  expect(decided).toEqual({ ok: false, error: { code: "tool_request_unavailable" } });
  expect(await eventTypes(deps, owner, roomId)).toEqual(["tool_request.created"]);
});

// fails if: two Owners accepting at once write two decisions, or two versions of the agent
it("two Owners accepting at once decide once", async () => {
  const { deps, owner, roomId, agentId } = await setUp();
  const { auth: second } = await personIn(deps, owner.workspaceId, cid, "owner");
  await generate(deps, owner, roomId, agentId, searchAndAsk());
  const request = await onlyRequest(deps, owner, roomId);

  const decided = await Promise.all(
    [owner, second].map((who) => decideToolRequest(deps, who, { toolRequestId: request.id, decision: "accept" })),
  );

  expect(decided.map((each) => (each.ok ? each.value.status : each.error.code)).sort()).toEqual([
    "accepted",
    "tool_request_decided",
  ]);
  expect(await eventTypes(deps, owner, roomId)).toEqual(["tool_request.created", "tool_request.accepted"]);
  expect(await listPendingToolRequests(deps, owner)).toEqual({ ok: true, value: [] });
});

// fails if: an acceptance that loses the race to a decline, at the Room's lock, keeps the version it wrote before it
it("an acceptance that meets a decline already made gives nothing", async () => {
  const { deps, owner, roomId, agentId } = await setUp();
  const { auth: second } = await personIn(deps, owner.workspaceId, cid, "owner");
  await generate(deps, owner, roomId, agentId, searchAndAsk());
  const request = await onlyRequest(deps, owner, roomId);

  // The decline reaches the Room's row first; the acceptance, which wrote the agent's version, queues behind it.
  const { all } = await holdingRoom(roomId, async () => {
    const declined = await startAndWait(1, () =>
      decideToolRequest(deps, owner, { toolRequestId: request.id, decision: "decline" }),
    );
    const accepted = await startAndWait(2, () =>
      decideToolRequest(deps, second, { toolRequestId: request.id, decision: "accept" }),
    );
    return { all: Promise.all([declined.pending, accepted.pending]) };
  });

  expect(await all).toEqual([
    { ok: true, value: { status: "declined" } },
    { ok: false, error: { code: "tool_request_decided" } },
  ]);
  const next = new FakeAgentRuntime().willReply("Done.");
  await generate(deps, owner, roomId, agentId, next);
  expect(next.calls[0]?.systemPrompt).not.toContain("github_acme");
});

// fails if: the card reaches who left the Room, an Owner who only reads it, or a member once the Tool moved to the
// audience of a Collection (two audiences in one workspace), or such a Tool is still given
it("the card is only for an active member while the Tool is for the whole workspace, and a moved Tool is not given", async () => {
  const { deps, owner, roomId, agentId, githubId } = await setUp();
  const member = await personIn(deps, owner.workspaceId, bea, "member");
  await joinRoom(deps, member.headers, roomId);
  const { auth: outsideOwner } = await personIn(deps, owner.workspaceId, cid, "owner");
  await generate(deps, owner, roomId, agentId, searchAndAsk());
  expect((await onlyRequest(deps, member.auth, roomId)).reason).toBe(REASON);

  const asOutsideOwner = await listRoomToolRequests(deps, outsideOwner, roomId);
  await leaveRoom(deps, member.headers, roomId);
  const afterLeaving = await listRoomToolRequests(deps, member.auth, roomId);

  expect(asOutsideOwner).toEqual({ ok: true, value: { requests: [], canDecide: false } });
  expect(afterLeaving).toEqual({ ok: false, error: { code: "room_not_found" } });
  const hr = await createCollection(deps, owner, { name: "HR", items: [] });
  if (!hr.ok) throw new Error(hr.error.code);
  const moved = await changeToolAudience(deps, owner, { toolId: githubId, audienceCollectionId: hr.value.id });
  if (!moved.ok) throw new Error(moved.error.code);
  expect(await listRoomToolRequests(deps, owner, roomId)).toEqual({
    ok: true,
    value: { requests: [], canDecide: true },
  });
  const pending = await listPendingToolRequests(deps, owner);
  if (!pending.ok) throw new Error(pending.error.code);
  expect(pending.value.map((each) => each.toolId)).toEqual([githubId]);
  expect(
    await decideToolRequest(deps, owner, { toolRequestId: pending.value[0]?.id ?? "", decision: "accept" }),
  ).toEqual({ ok: false, error: { code: "tool_request_unavailable" } });
});

// fails if: of two Tools with the same name, the request reaches the wrong one, or one's request answers for the other
it("two Tools with the same name are asked for apart, by the id the search gives each", async () => {
  const { deps, server, owner, roomId, agentId, linearId } = await setUp();
  const second = await toolWith(deps, server, owner, { name: "GitHub", url: "https://mcp.github2.test/mcp", count: 2 });
  // ADR-0168: the second GitHub came to Atlas too; the editor leaves it with Linear only.
  await giveAtlasTools(deps, owner, agentId, [linearId]);
  const ask = await requestToolOf(deps, owner, roomId, agentId);

  const first = await ask("github_acme");
  const other = await ask("github_acme_2");

  expect([first.outcome, other.outcome]).toEqual(["requested", "requested"]);
  const listed = await listRoomToolRequests(deps, owner, roomId);
  if (!listed.ok) throw new Error(listed.error.code);
  expect(listed.value.requests.map((each) => each.tool.id)).toContain(second);
  expect(listed.value.requests).toHaveLength(2);
});

// fails if: an acceptance read the Tool before waiting for the agent, and a change of its audience slipped in between
it("a change of the Tool's audience waits for an acceptance already past the Tool", async () => {
  const { deps, owner, roomId, agentId, githubId } = await setUp();
  await generate(deps, owner, roomId, agentId, searchAndAsk());
  const request = await onlyRequest(deps, owner, roomId);
  const hr = await createCollection(deps, owner, { name: "HR", items: [] });
  if (!hr.ok) throw new Error(hr.error.code);
  let changed = false;

  const { all } = await holdingAgent(agentId, async () => {
    const accepted = await startAndWait(1, () =>
      decideToolRequest(deps, owner, { toolRequestId: request.id, decision: "accept" }),
    );
    const moved = await startAndWait(2, () =>
      changeToolAudience(deps, owner, { toolId: githubId, audienceCollectionId: hr.value.id }).finally(() => {
        changed = true;
      }),
    );
    // The acceptance holds the Tool while it waits for the agent: the change cannot pass it.
    expect(changed).toBe(false);
    return { all: Promise.all([accepted.pending, moved.pending]) };
  });

  const [accepted, moved] = await all;
  expect(accepted).toEqual({ ok: true, value: { status: "accepted" } });
  expect(moved.ok).toBe(true);
});

// fails if: an acceptance holds the Tool so another agent's request in the same Room, which holds the Room and points at
// the Tool by a foreign key, waits for it while the acceptance waits for the Room (a deadlock, 40P01)
it("another agent's request for the same Tool in the Room does not wait for an acceptance holding the Tool", async () => {
  const { deps, owner, roomId, agentId } = await setUp();
  await generate(deps, owner, roomId, agentId, searchAndAsk());
  const request = await onlyRequest(deps, owner, roomId);
  const nova = await createAgent(deps, owner, { ...ATLAS, name: "Nova" });
  if (!nova.ok) throw new Error(nova.error.code);
  const added = await addRoomAgent(deps, owner, { roomId, eventId: randomUUID(), agentId: nova.value.id });
  if (!added.ok) throw new Error(added.error.code);
  let asked = false;

  const { all } = await holdingAgent(agentId, async () => {
    // The acceptance has taken the Tool, and waits for Atlas's row.
    const accepted = await startAndWait(1, () =>
      decideToolRequest(deps, owner, { toolRequestId: request.id, decision: "accept" }),
    );
    const novaAsks = await startAndWait(2, () =>
      requestToolForAgent(deps, owner, {
        roomId,
        agentId: nova.value.id,
        runId: randomUUID(),
        agentToolIds: [],
        byRoutine: false,
        permissionsVersion: null,
        toolPrefix: "github_acme",
        reason: REASON,
      }).finally(() => {
        asked = true;
      }),
    );
    // Nova's request went through the Room and the Tool's foreign key while the acceptance still held the Tool.
    await expect.poll(() => asked, { timeout: 5_000, interval: 10 }).toBe(true);
    return { all: Promise.all([accepted.pending, novaAsks.pending]) };
  });

  const [accepted, novaAsked] = await all;
  expect(accepted).toEqual({ ok: true, value: { status: "accepted" } });
  expect(novaAsked).toEqual({ ok: true, value: { outcome: "requested", toolName: "GitHub" } });
});
