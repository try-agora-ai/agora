import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeAgentRuntime } from "../../testing/fakes/agent-runtime.ts";
import { FakeToolServer } from "../../testing/fakes/tool-server.ts";
import { memberOfRoom, roomWithAgent } from "../../testing/runs.ts";
import { askApproval, giveAtlasTools } from "../../testing/tools.ts";
import { classifyToolOperations, completeToolOAuth, startOwnToolAccount, startToolOAuth } from "../library/index.ts";
import { listRoomEvents, postMessage } from "../rooms/index.ts";
import { decideApproval } from "./decide-approval.ts";
import { generateRunReply } from "./generate-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";
import type { RunLimits } from "./run-budget.ts";

// #625 (ADR-0078): a run on a personal Tool acts with the own account of whoever asked for it, or not at all, and only
// that person approves a write made with it. The Tool's server and the vault are faked in memory: the server takes the
// tokens it is told to, so which one a run used shows in whether its call went through.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const SERVER = "https://mcp.github.test/mcp";
const LIMITS: RunLimits = { maxSteps: 64, maxActiveMs: 1_800_000, maxCostMicroUsd: 5_000_000 };
const MISSING = "This Tool acts with your own account, which you have not connected: connect it in My accounts.";
const REFUSED = "Your own account on this Tool needs reconnecting, in My accounts: nothing was done.";
const operation = (name: string, readOnlyHint: boolean) => ({
  name,
  description: null,
  inputSchema: { type: "object" },
  readOnlyHint,
});

/** Ada's Room with Atlas given GitHub, a personal Tool, with list_issues Read; Bea is a member of the Room. */
async function personalToolInRoom() {
  const toolServer = new FakeToolServer();
  toolServer.serve(SERVER, "shared-token", [operation("list_issues", true), operation("create_issue", false)]);
  toolServer.willAnswer(SERVER, "list_issues", { text: "ENG-1", isError: false });
  const deps = makeTestDeps({ toolServer });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada, "@Atlas what is open?");
  const started = await startToolOAuth(deps, owner, {
    name: "GitHub",
    serverUrl: SERVER,
    audienceCollectionId: null,
    accountMode: "personal",
  });
  if (!started.ok) throw new Error(started.error.code);
  const installed = await completeToolOAuth(
    deps,
    owner,
    deps.connectionCredentials.approveMcp(started.value.authorizationUrl, "shared-token"),
  );
  if (!installed.ok) throw new Error(installed.error.code);
  const { toolId } = installed.value;
  const classified = await classifyToolOperations(deps, owner, {
    toolId,
    operations: [{ name: "list_issues", access: "read" }],
  });
  if (!classified.ok) throw new Error(classified.error.code);
  await giveAtlasTools(deps, owner, agentId, [toolId]);
  const member = await memberOfRoom(deps, owner, roomId, bea);
  return { deps, toolServer, owner, member, roomId, agentId, toolId };
}

/** `person` connects their own account, which the authorization server grants as `token`. */
async function connectOwn(deps: TestDeps, person: AuthContext, toolId: string, token: string) {
  const started = await startOwnToolAccount(deps, person, { toolId });
  if (!started.ok) throw new Error(started.error.code);
  const done = await completeToolOAuth(
    deps,
    person,
    deps.connectionCredentials.approveMcp(started.value.authorizationUrl, token),
  );
  if (!done.ok) throw new Error(done.error.code);
}

/**
 * A run of Atlas asked by `person`, for a new message of theirs, whose model calls list_issues once when `calls`, or
 * only replies, as it would without the Tool.
 */
async function runAskedBy(deps: TestDeps, person: AuthContext, roomId: string, agentId: string, calls = true) {
  const posted = await postMessage(deps, person, { roomId, eventId: randomUUID(), text: "What is open?" });
  if (!posted.ok) throw new Error(posted.error.code);
  const [run] = await queueRuns(deps, person, { roomId, triggerSeq: posted.value.event.seq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  const agentRuntime = calls
    ? new FakeAgentRuntime().willCallTool("github__list_issues", {}, (output) => output)
    : new FakeAgentRuntime().willReply("Nothing.");
  const reply = await generateRunReply({ ...deps, agentRuntime }, person, {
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
  });
  return {
    offered: agentRuntime.toolsOffered.flat(),
    writes: agentRuntime.toolsDescribed.flat().flatMap((tool) => (tool.write ? [tool.name] : [])),
    text: reply.ok && reply.value.kind === "finished" ? reply.value.text : undefined,
  };
}

const callsOf = (server: FakeToolServer) => server.requests.filter((request) => request.kind === "call").length;

// fails if: a run reads with the workspace's account or another person's instead of the own account of who asked
it("a run asked by Ada reads with Ada's account, and one asked by Bea with Bea's, which alone is refused", async () => {
  const { deps, toolServer, owner, member, roomId, agentId, toolId } = await personalToolInRoom();
  toolServer.alsoTakes(SERVER, "ada-token");
  await connectOwn(deps, owner, toolId, "ada-token");
  // The server does not take Bea's token: only a run that reads with it is refused.
  await connectOwn(deps, member, toolId, "bea-token");

  const byAda = await runAskedBy(deps, owner, roomId, agentId);
  const byBea = await runAskedBy(deps, member, roomId, agentId);
  const byAdaAgain = await runAskedBy(deps, owner, roomId, agentId);
  const byBeaAgain = await runAskedBy(deps, member, roomId, agentId);

  expect(byAda.text).toContain("ENG-1");
  expect(byBea.text).toBe(REFUSED);
  expect(byAdaAgain.text).toContain("ENG-1");
  // Bea's account alone needs reconnecting: her next run reaches nothing and is told to connect it (#626: it asks her
  // for it when the run can pause), and Ada's still reads.
  expect(byBeaAgain.text).toBe(MISSING);
  expect(byAdaAgain.offered).toContain("github__list_issues");
  expect(callsOf(toolServer)).toBe(2);
});

// fails if: a run of someone without their own account reaches the server with any account, or is not told to connect
// it (#626: offered, so a run that can pause asks them for it)
it("a run asked by someone without their own account reaches nothing, and is told to connect it", async () => {
  const { deps, toolServer, member, roomId, agentId } = await personalToolInRoom();

  const byBea = await runAskedBy(deps, member, roomId, agentId);

  expect(byBea.text).toBe(MISSING);
  // A run that cannot pause is offered nothing that would pause it (#626).
  expect(byBea.writes).toEqual([]);
  expect(deps.logger.lines.filter((line) => line.msg === "run tool called").map((line) => line.outcome)).toEqual([
    "not_available",
  ]);
  expect(toolServer.requests.filter((request) => request.kind === "call")).toEqual([]);
});

// fails if: someone other than the owner of the account decides a write made with it, or the owner is refused
it("only who asked for the run decides a write made with their own account", async () => {
  const { deps, owner, member, roomId, agentId, toolId } = await personalToolInRoom();
  await connectOwn(deps, owner, toolId, "ada-token");
  const posted = await postMessage(deps, owner, { roomId, eventId: randomUUID(), text: "Open an issue" });
  if (!posted.ok) throw new Error(posted.error.code);
  const { approvalId } = await askApproval(deps, owner, {
    roomId,
    agentId,
    triggerSeq: posted.value.event.seq,
    toolId,
    args: { title: "Checkout fails" },
  });
  const decide = (person: AuthContext) =>
    decideApproval(deps, person, { roomId, approvalId, eventId: randomUUID(), decision: "approve" });

  const byBea = await decide(member);
  const byAda = await decide(owner);

  // #693: the request says whose own account it uses, for the Room to show the decision to them alone.
  const log = await listRoomEvents(deps, owner, { roomId, limit: 100 });
  if (!log.ok) throw new Error(log.error.code);
  const requested = log.value.events.find((event) => event.type === "approval.requested");
  expect(requested?.type === "approval.requested" && requested.payload.accountOwner).toBe(owner.userId);
  expect(byBea).toEqual({ ok: false, error: { code: "cannot_decide_approval" } });
  expect(byAda.ok && byAda.value.decision).toBe("approved");
});
