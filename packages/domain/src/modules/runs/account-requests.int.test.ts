import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeAgentRuntime } from "../../testing/fakes/agent-runtime.ts";
import { FakeToolServer } from "../../testing/fakes/tool-server.ts";
import { memberOfRoom, roomWithAgent } from "../../testing/runs.ts";
import { askApproval, giveAtlasTools } from "../../testing/tools.ts";
import {
  classifyToolOperations,
  completeToolOAuth,
  startOwnToolAccount,
  startToolOAuth,
  startToolReconnection,
} from "../library/index.ts";
import { listRoomEvents, postMessage } from "../rooms/index.ts";
import { completeToolReturn } from "./account-requests.ts";
import { beginGeneration } from "./begin-generation.ts";
import { changeRunState } from "./change-run-state.ts";
import { decideApproval } from "./decide-approval.ts";
import { executeAction } from "./execute-action.ts";
import { expireApproval } from "./expire-approval.ts";
import { generateRunReply } from "./generate-run-reply.ts";
import { listRoomsWithApprovals } from "./list-rooms-with-approvals.ts";
import { queueRuns } from "./queue-runs.ts";
import { requestApproval } from "./request-approval.ts";
import { resumeAfterDecision } from "./resume-after-decision.ts";
import type { RunLimits } from "./run-budget.ts";
import { stopRun } from "./stop-run.ts";

// #626 (ADR-0078): a run that needs the own account of who asked for it, on a personal Tool they have not connected,
// asks them for it as an approval of its own kind: their connecting approves it, and the run goes on from the call it
// paused on, calling the Tool once with their account. The Tool's server and the vault are faked in memory.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const SERVER = "https://mcp.github.test/mcp";
const LIMITS: RunLimits = { maxSteps: 64, maxActiveMs: 1_800_000, maxCostMicroUsd: 5_000_000 };
const operation = (name: string, readOnlyHint: boolean) => ({
  name,
  description: null,
  inputSchema: { type: "object" },
  readOnlyHint,
});

/** Ada's Room with Atlas given GitHub, a personal Tool, with list_issues Read; Bea, a member, has no account on it. */
async function setUp(people = { owner: ada, member: bea }) {
  const toolServer = new FakeToolServer();
  toolServer.serve(SERVER, "shared-token", [operation("list_issues", true), operation("create_issue", false)]);
  toolServer.alsoTakes(SERVER, "bea-token");
  toolServer.alsoTakes(SERVER, "ada-token");
  toolServer.willAnswer(SERVER, "list_issues", { text: "ENG-1", isError: false });
  const deps = makeTestDeps({ toolServer });
  const { owner, roomId, agentId } = await roomWithAgent(deps, people.owner, "@Atlas hello");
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
  await classifyToolOperations(deps, owner, { toolId, operations: [{ name: "list_issues", access: "read" }] });
  await giveAtlasTools(deps, owner, agentId, [toolId]);
  const member = await memberOfRoom(deps, owner, roomId, people.member);
  return { deps, toolServer, owner, member, roomId, agentId, toolId };
}

/** Bea's run pauses on list_issues and asks her for her account: the run's id and the request's. */
async function askedForAccount(
  deps: TestDeps,
  person: AuthContext,
  roomId: string,
  agentId: string,
  operation = "list_issues",
) {
  const posted = await postMessage(deps, person, { roomId, eventId: randomUUID(), text: "What is open?" });
  if (!posted.ok) throw new Error(posted.error.code);
  const [run] = await queueRuns(deps, person, { roomId, triggerSeq: posted.value.event.seq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  await changeRunState(deps, person, { runId: run.runId, status: "working" });
  const begun = await beginGeneration(deps, person, { runId: run.runId });
  if (!begun.ok) throw new Error(begun.error.code);
  const agentRuntime = new FakeAgentRuntime().willAskApproval(`github__${operation}`, {});
  const generated = await generateRunReply({ ...deps, agentRuntime }, person, {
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
  if (!generated.ok || generated.value.kind !== "approval_needed") throw new Error("the run did not pause");
  const requested = await requestApproval(deps, person, {
    runId: run.runId,
    park: 1,
    permissionsVersion: begun.value.permissionsVersion,
    action: generated.value.action,
    ttlMs: 60_000,
  });
  if (!requested.ok || requested.value.kind !== "requested") throw new Error("nothing was requested");
  return {
    runId: run.runId,
    approvalId: requested.value.approvalId,
    permissionsVersion: begun.value.permissionsVersion,
    offered: agentRuntime.toolsOffered.flat(),
    noticed: requested.value.noticed,
  };
}

/** Bea connects her own account, coming back through the Tools' return. */
async function connects(deps: TestDeps, person: AuthContext, toolId: string, token = "bea-token") {
  const started = await startOwnToolAccount(deps, person, { toolId });
  if (!started.ok) throw new Error(started.error.code);
  const back = deps.connectionCredentials.approveMcp(started.value.authorizationUrl, token);
  const done = await completeToolReturn(deps, person, back);
  if (!done.ok) throw new Error(done.error.code);
}

const calls = (server: FakeToolServer) => server.requests.filter((request) => request.kind === "call");

// fails if: the run calls the server before Bea connects, the request is not hers alone, connecting does not resume
// the run, or the call it paused on is not made once, with her account
it("connecting resumes the run, which calls the Tool once with the requester's account", async () => {
  const { deps, toolServer, owner, member, roomId, agentId, toolId } = await setUp();
  const { runId, approvalId, permissionsVersion, noticed } = await askedForAccount(deps, member, roomId, agentId);

  // #388's lists of Rooms do not count it, so no member is told they changed.
  expect(noticed).toBe(0);
  const log = await listRoomEvents(deps, owner, { roomId, limit: 100 });
  const requested = log.ok ? log.value.events.find((event) => event.type === "approval.requested") : undefined;
  expect(
    requested?.type === "approval.requested" && [requested.payload.needsAccount, requested.payload.accountOwner],
  ).toEqual([true, member.userId]);
  expect(calls(toolServer)).toEqual([]);
  // Nobody approves it by hand, its requester included: their connecting does.
  const byHand = await decideApproval(deps, member, { roomId, approvalId, eventId: randomUUID(), decision: "approve" });
  expect(byHand).toEqual({ ok: false, error: { code: "cannot_decide_approval" } });

  await connects(deps, member, toolId);
  const resumed = await resumeAfterDecision(deps, member, { runId, approvalId });
  const acted = await executeAction(deps, member, { runId, approvalId, permissionsVersion });

  expect(deps.runLauncher.decisions).toEqual([{ runId, approvalId }]);
  expect(resumed).toEqual({ ok: true, value: { decision: "approved" } });
  expect(acted.ok && acted.value.result).toContain("ENG-1");
  expect(calls(toolServer)).toHaveLength(1);
});

// fails if: a request for an account counts as a write waiting for the Room's decision, in the list of Rooms
it("the request is not an approval the Room's members are asked to decide", async () => {
  const { deps, owner, member, roomId, agentId } = await setUp();
  await askedForAccount(deps, member, roomId, agentId);

  const rooms = await listRoomsWithApprovals(deps, owner);

  expect(rooms.find((room) => room.id === roomId)?.pendingApprovals).toBe(0);
});

// fails if: a request nobody answered in time does not let the agent answer without the Tool, or calls it
it("past its time, the run goes on without the Tool, and nothing is called", async () => {
  const { deps, toolServer, member, roomId, agentId } = await setUp();
  const { runId, approvalId } = await askedForAccount(deps, member, roomId, agentId);

  await expireApproval(deps, member, { approvalId });
  const resumed = await resumeAfterDecision(deps, member, { runId, approvalId });

  expect(resumed).toEqual({
    ok: true,
    value: {
      decision: "expired",
      result: "The person did not connect their own account to this Tool in time: it was not used. Answer without it.",
    },
  });
  expect(calls(toolServer)).toEqual([]);
});

// fails if: stopping the run while it waits for the account leaves the request pending, or a later connection resumes it
it("stopping the run while it waits cancels the request, and connecting afterwards resumes nothing", async () => {
  const { deps, member, roomId, agentId, toolId } = await setUp();
  const { runId } = await askedForAccount(deps, member, roomId, agentId);

  const stopped = await stopRun(deps, member, { roomId, runId, eventId: randomUUID() });
  await connects(deps, member, toolId);

  expect(stopped.ok).toBe(true);
  expect(deps.runLauncher.decisions).toEqual([]);
});

const decisionsIn = async (deps: TestDeps, auth: AuthContext, roomId: string) => {
  const log = await listRoomEvents(deps, auth, { roomId, limit: 100 });
  return log.ok
    ? log.value.events.filter((event) => event.type.startsWith("approval.")).map((event) => event.type)
    : [];
};

// fails if: a person who connects their own account releases a request of someone else, in their workspace or another
it("another person connecting their own account releases nobody else's request, in any workspace", async () => {
  const first = await setUp();
  const second = await setUp({
    owner: { subject: "google-cy", email: "cy@globex.test", name: "Cy" },
    member: { subject: "google-di", email: "di@globex.test", name: "Di" },
  });
  await askedForAccount(first.deps, first.member, first.roomId, first.agentId);
  await askedForAccount(second.deps, second.member, second.roomId, second.agentId);

  await connects(first.deps, first.owner, first.toolId, "ada-token");

  expect(first.deps.runLauncher.decisions).toEqual([]);
  expect(await decisionsIn(first.deps, first.owner, first.roomId)).toEqual(["approval.requested"]);
  expect(await decisionsIn(second.deps, second.owner, second.roomId)).toEqual(["approval.requested"]);
});

// fails if: an Owner's return from reconnecting the Tool's own credential, not their own account, releases their request
it("reconnecting the Tool's credential is no connection of one's own account", async () => {
  const { deps, owner, roomId, agentId, toolId } = await setUp();
  await askedForAccount(deps, owner, roomId, agentId);

  const started = await startToolReconnection(deps, owner, { toolId });
  if (!started.ok) throw new Error(started.error.code);
  const back = await completeToolReturn(
    deps,
    owner,
    deps.connectionCredentials.approveMcp(started.value.authorizationUrl, "shared-token"),
  );

  expect(back.ok).toBe(true);
  expect(deps.runLauncher.decisions).toEqual([]);
  expect(await decisionsIn(deps, owner, roomId)).toEqual(["approval.requested"]);
});

// fails if: the requester cannot dismiss the request, the model is not told they chose not to, or another member of the
// Room dismisses or approves it in their place
it("only the requester dismisses the request, and the run goes on without the Tool", async () => {
  const { deps, owner, member, roomId, agentId } = await setUp();
  const { runId, approvalId } = await askedForAccount(deps, member, roomId, agentId);

  const byOwner = await Promise.all(
    (["approve", "decline"] as const).map((decision) =>
      decideApproval(deps, owner, { roomId, approvalId, eventId: randomUUID(), decision }),
    ),
  );
  const dismissed = await decideApproval(deps, member, {
    roomId,
    approvalId,
    eventId: randomUUID(),
    decision: "decline",
  });
  const resumed = await resumeAfterDecision(deps, member, { runId, approvalId });

  expect(byOwner.map((each) => !each.ok && each.error.code)).toEqual([
    "cannot_decide_approval",
    "cannot_decide_approval",
  ]);
  expect(dismissed.ok && dismissed.value.noticed).toBe(0);
  expect(resumed).toEqual({
    ok: true,
    value: {
      decision: "declined",
      result: "Bea chose not to connect their own account to this Tool: it was not used. Answer without it.",
    },
  });
});

// fails if: a write the run asked the account for runs once the account is connected, without its own approval, or
// the model is not told to ask for it
it("a write waits for its own approval once the account is connected, and nothing is called", async () => {
  const { deps, toolServer, member, roomId, agentId, toolId } = await setUp();
  const { runId, approvalId, permissionsVersion } = await askedForAccount(
    deps,
    member,
    roomId,
    agentId,
    "create_issue",
  );

  await connects(deps, member, toolId);
  await resumeAfterDecision(deps, member, { runId, approvalId });
  const acted = await executeAction(deps, member, { runId, approvalId, permissionsVersion });

  expect(acted.ok && acted.value.result).toBe(
    "Your own account is now connected. This action changes something, so it needs your approval: ask for it again.",
  );
  expect(calls(toolServer)).toEqual([]);
});

// fails if: a run that cannot pause is paused by a write, or the run asked for an account is offered a Tool its agent
// was not given
it("with the account connected, a run that cannot pause is told the write needs an approval, and nothing is called", async () => {
  const { deps, toolServer, member, roomId, agentId, toolId } = await setUp();
  await connects(deps, member, toolId);
  const posted = await postMessage(deps, member, { roomId, eventId: randomUUID(), text: "Open one" });
  if (!posted.ok) throw new Error(posted.error.code);
  const [run] = await queueRuns(deps, member, { roomId, triggerSeq: posted.value.event.seq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");

  const reply = await generateRunReply(
    { ...deps, agentRuntime: new FakeAgentRuntime().willAskApproval("github__create_issue", {}) },
    member,
    {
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
    },
  );

  expect(reply.ok && reply.value.kind === "finished" && reply.value.text).toBe(
    "No approval asked: This action needs approval, which is not available yet.",
  );
  expect(calls(toolServer)).toEqual([]);
});

// fails if: a write waiting for the Room's decision is not counted beside a request for an account, or the request of a
// write reads as one for an account
it("a write waiting beside the request is counted, and reads as a write", async () => {
  const { deps, owner, member, roomId, agentId, toolId } = await setUp();
  await askedForAccount(deps, member, roomId, agentId);
  await askApproval(deps, owner, { roomId, agentId, triggerSeq: 1, toolId, args: {} });

  const rooms = await listRoomsWithApprovals(deps, owner);
  const log = await listRoomEvents(deps, owner, { roomId, limit: 100 });

  expect(rooms.find((room) => room.id === roomId)?.pendingApprovals).toBe(1);
  expect(
    log.ok &&
      log.value.events.flatMap((event) => (event.type === "approval.requested" ? [event.payload.needsAccount] : [])),
  ).toEqual([true, undefined]);
});

// fails if: the run asked for an account is offered a Tool its agent was not given, whatever its account
it("a personal Tool its agent was not given is not offered, with or without an account", async () => {
  const { deps, toolServer, owner, member, roomId, agentId } = await setUp();
  const other = "https://mcp.linear.test/mcp";
  toolServer.serve(other, "linear-token", [operation("list_projects", true)]);
  const started = await startToolOAuth(deps, owner, {
    name: "Linear",
    serverUrl: other,
    audienceCollectionId: null,
    accountMode: "personal",
  });
  if (!started.ok) throw new Error(started.error.code);
  await completeToolOAuth(
    deps,
    owner,
    deps.connectionCredentials.approveMcp(started.value.authorizationUrl, "linear-token"),
  );

  const { offered } = await askedForAccount(deps, member, roomId, agentId);

  expect(offered.filter((name) => name.includes("__")).sort()).toEqual(["github__create_issue", "github__list_issues"]);
});
