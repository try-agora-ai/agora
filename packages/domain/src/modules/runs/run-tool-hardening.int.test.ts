import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { ToolServerError, ToolServerOperation } from "../../ports/tool-server.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeAgentRuntime } from "../../testing/fakes/agent-runtime.ts";
import { FakeToolServer } from "../../testing/fakes/tool-server.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { askApproval, giveAtlasTools } from "../../testing/tools.ts";
import { classifyToolOperations, createTool, getTool } from "../library/index.ts";
import { postMessage } from "../rooms/index.ts";
import { decideApproval } from "./decide-approval.ts";
import { executeAction } from "./execute-action.ts";
import { generateRunReply } from "./generate-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";
import { resumeAfterDecision } from "./resume-after-decision.ts";
import type { RunLimits } from "./run-budget.ts";

// #1402: a Tool's server that lists badly or answers with a refusal, a limit or a removed operation does not break the
// Tool, the run nor what the model reads (sondagens P5, P7, P10, P11, P12; ADR-0063 as amended).

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };
const URL = "https://mcp.linear.test/mcp";
const TOKEN = "lin_api_dedicated-account";
const LIMITS: RunLimits = { maxSteps: 64, maxActiveMs: 1_800_000, maxCostMicroUsd: 5_000_000 };

const operation = (name: string, extra: Partial<ToolServerOperation> = {}): ToolServerOperation => ({
  name,
  description: `${name} in Linear`,
  inputSchema: { type: "object" },
  readOnlyHint: true,
  ...extra,
});

const LINEAR = [operation("list_issues"), operation("create_issue", { readOnlyHint: false })];

function withServer(operations: ToolServerOperation[] = LINEAR) {
  const toolServer = new FakeToolServer();
  toolServer.serve(URL, TOKEN, operations);
  toolServer.willAnswer(URL, "list_issues", { text: '[{"id":"ENG-1"}]', isError: false });
  toolServer.willAnswer(URL, "create_issue", { text: '{"id":"ENG-2"}', isError: false });
  return { deps: makeTestDeps({ toolServer }), toolServer };
}

async function linearOf(deps: TestDeps, owner: AuthContext, read: string[] = ["list_issues"]): Promise<string> {
  const created = await createTool(deps, owner, {
    name: "Linear",
    serverUrl: URL,
    token: TOKEN,
    accountName: "agora-bot@acme.test",
    audienceCollectionId: null,
  });
  if (!created.ok) throw new Error(created.error.code);
  const operations = read.map((name) => ({ name, access: "read" as const }));
  const classified = await classifyToolOperations(deps, owner, { toolId: created.value.id, operations });
  if (!classified.ok) throw new Error(classified.error.code);
  return created.value.id;
}

const generate = (deps: TestDeps, agentRuntime: FakeAgentRuntime, auth: AuthContext, runId: string) =>
  generateRunReply({ ...deps, agentRuntime }, auth, {
    runId,
    contextTokens: 1000,
    runWait: { pollMs: 2_000, maxMs: 600_000 },
    searchTopK: { fallback: 8, byModel: {} },
    signal: new AbortController().signal,
    limits: LIMITS,
    spent: { steps: 0, activeMs: 0, costMicroUsd: 0 },
    onSpent: () => undefined,
    unknownUsageCalls: 0,
    onProgress: () => undefined,
  });

/** Ada's Room with Atlas given the Linear Tool, and a run queued for her request. */
async function runWithLinear(deps: TestDeps, read?: string[]) {
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada, "@Atlas what is open?");
  const toolId = await linearOf(deps, owner, read);
  await giveAtlasTools(deps, owner, agentId, [toolId]);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  return { owner, roomId, agentId, toolId, runId: run.runId };
}

/** A new run of Atlas for one more request in the same Room. */
async function runOf(deps: TestDeps, owner: AuthContext, roomId: string, agentId: string): Promise<string> {
  const posted = await postMessage(deps, owner, { roomId, eventId: randomUUID(), text: "And now?" });
  if (!posted.ok) throw new Error(posted.error.code);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: posted.value.event.seq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  return run.runId;
}

const replyText = (reply: Awaited<ReturnType<typeof generate>>) =>
  reply.ok && reply.value.kind === "finished" ? reply.value.text : "";

const outcomes = (deps: TestDeps) =>
  deps.logger.lines.filter((line) => line.msg === "run tool called").map((line) => line.outcome);

// fails if: a server that lists an operation twice breaks creating the Tool with a database error (P5)
it("a server that lists an operation twice gives a Tool with it once, as listed first", async () => {
  const { deps } = withServer([
    operation("list_issues", { description: "First" }),
    operation("list_issues", { description: "Second" }),
    operation("get_issue"),
  ]);
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);

  const toolId = await linearOf(deps, owner, []);

  const tool = await getTool(deps, owner, { toolId });
  expect(tool.ok && tool.value.operations.map(({ name, description }) => ({ name, description }))).toEqual([
    { name: "get_issue", description: "get_issue in Linear" },
    { name: "list_issues", description: "First" },
  ]);
});

// fails if: an operation whose schema is not an object at the top, or would not compile, reaches the model; or the
// Owner is not told why (P7, P10)
it("an operation with a schema the run cannot offer is not offered, and the Tool's page says why", async () => {
  const { deps } = withServer([
    operation("list_issues"),
    operation("list_teams", { inputSchema: { type: "array", items: { type: "string" } } }),
    operation("get_team", { inputSchema: { type: "object", properties: { id: { type: "strng" } } } }),
    operation("get_cycle", { inputSchema: { type: "object", properties: { id: { $ref: "#/$defs/Id" } } } }),
    operation("list_labels", {
      inputSchema: { type: "object", properties: { names: { type: "array", items: "string" } } },
    }),
  ]);
  const { owner, toolId, runId } = await runWithLinear(deps, [
    "list_issues",
    "list_teams",
    "get_team",
    "get_cycle",
    "list_labels",
  ]);
  const runtime = new FakeAgentRuntime().willReply("Nothing.");

  await generate(deps, runtime, owner, runId);

  expect(runtime.toolsOffered).toEqual([["linear_acme__list_issues", "wait_for_run"]]);
  const tool = await getTool(deps, owner, { toolId });
  expect(tool.ok && tool.value.operations.map(({ name, problem }) => ({ name, problem }))).toEqual([
    { name: "get_cycle", problem: 'The input schema refers to "#/$defs/Id", which it does not define.' },
    { name: "get_team", problem: 'The input schema has an unknown type "strng".' },
    { name: "list_issues", problem: null },
    { name: "list_labels", problem: "The input schema has items that is not a schema." },
    { name: "list_teams", problem: "The input schema is not an object at the top." },
  ]);
});

// fails if: a description of any size reaches the model whole, or the Tool's page loses its end (P7)
it("a description over 4 KB reaches the model cut with a notice, and the Tool's page keeps it whole", async () => {
  const long = `${"d".repeat(4 * 1024)}THE END`;
  const { deps } = withServer([operation("list_issues", { description: long })]);
  const { owner, toolId, runId } = await runWithLinear(deps);
  const runtime = new FakeAgentRuntime().willReply("Nothing.");

  await generate(deps, runtime, owner, runId);

  const [described] = runtime.toolsDescribed[0] ?? [];
  expect(described?.description).toBe(
    // #1401 puts the Tool and its account first; the server's description follows, cut.
    `[Linear · account agora-bot@acme.test · shared] ${"d".repeat(4 * 1024)} [The description was cut at 4 KB.] (the operation list_issues of the Tool Linear).`,
  );
  const tool = await getTool(deps, owner, { toolId });
  expect(tool.ok && tool.value.operations[0]?.description).toBe(long);
});

// fails if: a 403 of a valid token takes the Tool away from every Room as a token to reconnect, or the model is not
// told the account has no access (P12, decision C1)
it("a 403 on a read tells the model the account has no access, and the Tool stays offered", async () => {
  const { deps, toolServer } = withServer();
  const { owner, roomId, agentId, toolId, runId } = await runWithLinear(deps);
  toolServer.failNext("forbidden");
  const runtime = new FakeAgentRuntime()
    .willCallTool("linear_acme__list_issues", {}, (output) => output)
    .willReply("Nothing.");

  const reply = await generate(deps, runtime, owner, runId);
  await generate(deps, runtime, owner, await runOf(deps, owner, roomId, agentId));

  expect(replyText(reply)).toBe(
    "The Tool's account has no access to this: nothing was done. Ask for something it can see, or tell the person who asked.",
  );
  expect(outcomes(deps)).toEqual(["forbidden"]);
  expect(runtime.toolsOffered[1]).toEqual(["linear_acme__create_issue", "linear_acme__list_issues", "wait_for_run"]);
  const tool = await getTool(deps, owner, { toolId });
  expect(tool.ok && tool.value.needsReconnecting).toBe(false);
});

// fails if: a rate limit reads as "the Tool did not answer", loses how long to wait, or is tried again on its own (P12)
it.each([
  {
    name: "with Retry-After",
    failure: { code: "rate_limited", retryAfterSeconds: 30 } as const,
    text: "The Tool's server is rate limited: nothing was done. Try again after 30 s.",
  },
  {
    name: "without Retry-After",
    failure: { code: "rate_limited", retryAfterSeconds: null } as const,
    text: "The Tool's server is rate limited: nothing was done. Try again later.",
  },
])("a 429 on a read $name tells the model to wait", async ({ failure, text }) => {
  const { deps, toolServer } = withServer();
  const { owner, runId } = await runWithLinear(deps);
  toolServer.failNext(failure);
  const runtime = new FakeAgentRuntime().willCallTool("linear_acme__list_issues", {}, (output) => output);

  const reply = await generate(deps, runtime, owner, runId);

  expect(replyText(reply)).toBe(text);
  expect(outcomes(deps)).toEqual(["rate_limited"]);
  // No new try: a call the fake answered once more would reach the server and be recorded.
  expect(toolServer.requests.filter((request) => request.kind === "call")).toEqual([]);
});

// fails if: an operation the server no longer has reads as "the Tool did not answer" (P11)
it("an operation the server no longer has tells the model the Tool changed", async () => {
  const { deps, toolServer } = withServer();
  const { owner, runId } = await runWithLinear(deps);
  toolServer.failNext("operation_missing");
  const runtime = new FakeAgentRuntime().willCallTool("linear_acme__list_issues", {}, (output) => output);

  const reply = await generate(deps, runtime, owner, runId);

  expect(replyText(reply)).toBe(
    "The Tool changed and no longer has this operation: nothing was done. An Owner of the workspace can update its list of operations.",
  );
  expect(outcomes(deps)).toEqual(["operation_missing"]);
});

/** An approved `create_issue` of Ada's run, ready to execute. */
async function approvedWrite(deps: TestDeps) {
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada, "@Atlas file the Safari bug");
  const toolId = await linearOf(deps, owner, []);
  await giveAtlasTools(deps, owner, agentId, [toolId]);
  const asked = await askApproval(deps, owner, {
    roomId,
    agentId,
    triggerSeq: requestSeq,
    toolId,
    args: { title: "Safari" },
  });
  const decided = await decideApproval(deps, owner, {
    roomId,
    approvalId: asked.approvalId,
    eventId: randomUUID(),
    decision: "approve",
  });
  if (!decided.ok) throw new Error(decided.error.code);
  const resumed = await resumeAfterDecision(deps, owner, asked);
  if (!resumed.ok || resumed.value.decision !== "approved") throw new Error("the approval was not approved");
  return { owner, toolId, input: asked };
}

const WRITE_FAILURES: Array<{ failure: ToolServerError; result: string }> = [
  {
    failure: { code: "forbidden" },
    result: "The Tool's account has no access to this: the action was not done.",
  },
  {
    failure: { code: "rate_limited", retryAfterSeconds: 12 },
    result: "The Tool's server is rate limited: the action was not done. Try again after 12 s.",
  },
  {
    failure: { code: "operation_missing" },
    result:
      "The Tool changed and no longer has this operation: the action was not done. An Owner of the workspace can update its list of operations.",
  },
];

// fails if: a write the server refused with 403 or 429, or for an operation it no longer has, is tried again, reads
// as "not known whether it was done", or a 403 marks the Tool to reconnect (P12)
it.each(WRITE_FAILURES)(
  "an approved write the server answers with $failure.code was not done",
  async ({ failure, result }) => {
    const { deps, toolServer } = withServer();
    const { owner, toolId, input } = await approvedWrite(deps);
    toolServer.failNext(failure);

    const executed = await executeAction(deps, owner, input);

    // The outcome goes with the result, so the Run Worker puts it on its span as agora.tool.outcome.
    expect(executed.ok && executed.value).toEqual({ status: "failed", result, outcome: failure.code });
    const tool = await getTool(deps, owner, { toolId });
    expect(tool.ok && tool.value.needsReconnecting).toBe(false);
    // No new try: a call the fake answered once more would reach the server and be recorded.
    expect(toolServer.requests.filter((request) => request.kind === "call")).toEqual([]);
  },
);

// fails if: an invalid operation of one workspace's Tool hides the same operation of another workspace's
it("an operation's schema problem is the Tool's own: another workspace's Tool with a valid one is offered it", async () => {
  const toolServer = new FakeToolServer();
  toolServer.serve(URL, TOKEN, [operation("list_issues", { inputSchema: { type: "array" } })]);
  const deps = makeTestDeps({ toolServer });
  const { auth: globex } = await ownerOfNewWorkspace(deps, bob);
  await linearOf(deps, globex);
  toolServer.serve(URL, TOKEN, [operation("list_issues")]);
  const { owner, runId } = await runWithLinear(deps);
  const runtime = new FakeAgentRuntime().willReply("Nothing.");

  await generate(deps, runtime, owner, runId);

  expect(runtime.toolsOffered).toEqual([["linear_acme__list_issues", "wait_for_run"]]);
});
