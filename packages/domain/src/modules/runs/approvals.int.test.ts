import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterEach, expect, it, onTestFinished } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err } from "../../platform/result.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { type FakeLinearMcpServer, startFakeLinearMcpServer } from "../../testing/fake-linear-mcp-server.ts";
import { collectionInRoom, roomAgentsForget, roomAgentsKnow } from "../../testing/library.ts";
import { holdingRoom, lockWaiters, startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { memberOfRoom, roomWithAgent } from "../../testing/runs.ts";
import { giveAtlasTools, linearTool, toolServerFor } from "../../testing/tools.ts";
import { testWorker } from "../../testing/worker.ts";
import { createCollection, grantAccess, retireTool } from "../library/index.ts";
import { listApprovalEntries, listRoomEvents } from "../rooms/index.ts";
import { findApproval, transitionApproval } from "./approvals.repo.ts";
import { beginGeneration } from "./begin-generation.ts";
import { changeRunState } from "./change-run-state.ts";
import { decideApproval } from "./decide-approval.ts";
import { executeAction } from "./execute-action.ts";
import { expireApproval } from "./expire-approval.ts";
import { interruptAction } from "./interrupt-action.ts";
import { queueRuns } from "./queue-runs.ts";
import { requestApproval } from "./request-approval.ts";
import { resendUnheardDecisions } from "./resend-unheard-decisions.ts";
import { resumeAfterDecision } from "./resume-after-decision.ts";
import { findRun } from "./runs.repo.ts";

// #386: the request of a run's write in the Room, its decision by a person and the action run once, against Postgres
// and the fake Linear on the network, through the real MCP client.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const cal = { subject: "google-cal", email: "cal@acme.test", name: "Cal" };
const olga = { subject: "google-olga", email: "olga@acme.test", name: "Olga" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };
const TOKEN = "lin_api_dedicated-account";
const ISSUE = { title: "Checkout fails on Safari", team: "ENG" };

let linear: FakeLinearMcpServer | undefined;
afterEach(async () => {
  await linear?.close();
  linear = undefined;
});

async function withLinear() {
  linear = await startFakeLinearMcpServer(TOKEN);
  return { deps: makeTestDeps({ toolServer: toolServerFor(linear) }), linear };
}

/** Ada's run in her Room, working on its first generation, Atlas given the Linear Tool, and Bea a member there. */
async function workingRun(deps: TestDeps, server: FakeLinearMcpServer, people = { owner: ada, member: bea }) {
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, people.owner, "@Atlas file the Safari bug");
  // The Tool's audience, linked before Bea is in the Room, so her lack of access to it is not the question here.
  const { collectionId } = await collectionInRoom(deps, owner, roomId, {
    name: "Engineering",
    source: { name: "Engineering wiki", kind: "notion" },
    documents: [],
  });
  const toolId = await linearTool(deps, owner, server, { token: TOKEN, audienceCollectionId: collectionId });
  await giveAtlasTools(deps, owner, agentId, [toolId]);
  const member = await memberOfRoom(deps, owner, roomId, people.member);
  const [queued] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!queued) throw new Error("no run was queued");
  const runId = queued.runId;
  const working = await changeRunState(deps, owner, { runId, status: "working" });
  if (!working.ok) throw new Error(working.error.code);
  const begun = await beginGeneration(deps, owner, { runId });
  if (!begun.ok) throw new Error(begun.error.code);
  const action = { toolId, toolName: "Linear", operation: "create_issue", args: ISSUE };
  return {
    owner,
    member,
    roomId,
    runId,
    toolId,
    collectionId,
    action,
    permissionsVersion: begun.value.permissionsVersion,
  };
}

/** The run of `workingRun` with its request in the Room. */
async function pendingApproval(
  deps: TestDeps,
  server: FakeLinearMcpServer,
  ttlMs = 60_000,
  people = { owner: ada, member: bea },
) {
  const run = await workingRun(deps, server, people);
  const requested = await requestApproval(deps, run.owner, {
    runId: run.runId,
    park: 1,
    permissionsVersion: run.permissionsVersion,
    action: run.action,
    ttlMs,
  });
  if (!requested.ok || requested.value.kind !== "requested") throw new Error("the approval was not requested");
  return { ...run, approvalId: requested.value.approvalId };
}

const decide = (
  deps: TestDeps,
  auth: AuthContext,
  input: { roomId: string; approvalId: string },
  decision: "approve" | "decline" = "approve",
) => decideApproval(deps, auth, { ...input, eventId: randomUUID(), decision });

const typesOf = async (deps: TestDeps, auth: AuthContext, roomId: string) => {
  const log = await listRoomEvents(deps, auth, { roomId, limit: 100 });
  if (!log.ok) throw new Error(log.error.code);
  return log.value.events.map((event) =>
    event.type === "run.state_changed" ? `run.${event.payload.status}` : event.type,
  );
};

const codeOf = (result: { ok: boolean; error?: { code: string } }) => (result.ok ? "ok" : result.error?.code);

// fails if: the request skips the gate's compare-and-set and enters the Room with a version of the Room's permissions
// its generation did not begin with, or moves the run (E11 of epic #4)
it("a request generated with another version of the Room's permissions writes nothing, and the run keeps working", async () => {
  const { deps, linear } = await withLinear();
  const run = await workingRun(deps, linear);
  await roomAgentsForget(deps, run.owner, run.roomId, run.collectionId);

  const requested = await requestApproval(deps, run.owner, {
    runId: run.runId,
    park: 1,
    permissionsVersion: run.permissionsVersion,
    action: run.action,
    ttlMs: 60_000,
  });

  expect(codeOf(requested)).toBe("permissions_changed");
  expect(await typesOf(deps, run.owner, run.roomId)).not.toContain("approval.requested");
  expect((await findRun(deps.db, run.owner, run.runId))?.status).toBe("working");
});

// fails if: the request does not carry every argument, the run does not wait awaiting_approval, or a retry writes a
// second request
it("the request carries every argument, the run waits for it, and asking again finds the same request", async () => {
  const { deps, linear } = await withLinear();
  const run = await pendingApproval(deps, linear);

  const again = await requestApproval(deps, run.owner, {
    runId: run.runId,
    park: 1,
    permissionsVersion: run.permissionsVersion,
    action: run.action,
    ttlMs: 60_000,
  });

  expect(again.ok && again.value.kind === "requested" && again.value.approvalId).toBe(run.approvalId);
  expect((await findRun(deps.db, run.owner, run.runId))?.status).toBe("awaiting_approval");
  const log = await listRoomEvents(deps, run.owner, { roomId: run.roomId, limit: 100 });
  if (!log.ok) throw new Error(log.error.code);
  const requests = log.value.events.filter((event) => event.type === "approval.requested");
  expect(requests).toHaveLength(1);
  expect(requests[0]?.payload).toMatchObject({ args: ISSUE, operation: "create_issue", requestedBy: run.owner.userId });
  // #693: a shared Tool's write is anyone's in the Room to decide.
  expect(requests[0]?.type === "approval.requested" && requests[0].payload.accountOwner).toBeUndefined();
  expect(linear.calls).toEqual([]);
});

// fails if: two of ten decisions at once both move the approval, or a later one is not told it was decided already
it("of ten decisions at once, one decides and the others are told it is not pending", async () => {
  const { deps, linear } = await withLinear();
  const run = await pendingApproval(deps, linear);

  const racing = await holdingRoom(run.roomId, async () => {
    const pending = Array.from({ length: 10 }, (_, i) =>
      decide(deps, i % 2 === 0 ? run.member : run.owner, run, i % 3 === 0 ? "decline" : "approve"),
    );
    // The barrier: all ten wait on the Room's row before any of them reads the approval under it.
    await expect.poll(lockWaiters, { timeout: 5_000, interval: 10 }).toBeGreaterThanOrEqual(10);
    // Wrapped: returned as it is, the lock would be held until they all finished.
    return { all: Promise.all(pending) };
  });
  const results = await racing.all;

  expect(results.map(codeOf).filter((code) => code === "ok")).toHaveLength(1);
  expect(results.map(codeOf).filter((code) => code === "approval_not_pending")).toHaveLength(9);
  const decisions = (await typesOf(deps, run.owner, run.roomId)).filter(
    (type) => type === "approval.approved" || type === "approval.declined",
  );
  expect(decisions).toHaveLength(1);
  expect(await listApprovalEntries(deps.db, run.owner, run.runId)).toHaveLength(1);
  expect(deps.runLauncher.decisions).toContainEqual({ runId: run.runId, approvalId: run.approvalId });
});

// fails if: a person who may not decide does, or learns more than the Room lets them: an Owner who only reads gets a
// refusal, and who does not read the Room, a suspended member, or a person of another workspace, nothing of it
it("only an active member decides: an Owner reading is refused, and who does not read the Room finds nothing", async () => {
  const { deps, linear } = await withLinear();
  const run = await pendingApproval(deps, linear);
  const reader = (await personIn(deps, run.owner.workspaceId, olga, "owner")).auth;
  const outsider = (await personIn(deps, run.owner.workspaceId, cal, "member")).auth;
  const stranger = (await ownerOfNewWorkspace(deps, bob, "Globex")).auth;
  await testWorker().db.$client.query(
    "update room_member set status = 'suspended', suspended_at = now() where room_id = $1 and user_id = $2",
    [run.roomId, run.member.userId],
  );

  expect(codeOf(await decide(deps, reader, run))).toBe("cannot_decide_approval");
  expect(codeOf(await decide(deps, outsider, run))).toBe("room_not_found");
  expect(codeOf(await decide(deps, run.member, run))).toBe("room_not_found");
  expect(codeOf(await decide(deps, stranger, run))).toBe("room_not_found");
  expect(codeOf(await decide(deps, run.owner, run, "decline"))).toBe("ok");
  expect(await listApprovalEntries(deps.db, run.owner, run.runId)).toEqual([
    { type: "approval.declined", actorId: run.owner.userId, roomId: run.roomId },
  ]);
});

// fails if: a decision after the approval's time decides it, or a decision after its expiry is not told so (P9)
it("a decision past the approval's time, or after it expired, is refused as expired", async () => {
  const { deps, linear } = await withLinear();
  const lapsed = await pendingApproval(deps, linear, 3_600_000);
  const later = { ...deps, clock: { now: () => new Date(deps.clock.now().getTime() + 3_600_001) } };

  expect(codeOf(await decide(later, lapsed.member, lapsed))).toBe("approval_expired");

  await expireApproval(deps, lapsed.owner, { approvalId: lapsed.approvalId });

  expect(codeOf(await decide(deps, lapsed.member, lapsed))).toBe("approval_expired");
  const resumed = await resumeAfterDecision(deps, lapsed.owner, { runId: lapsed.runId, approvalId: lapsed.approvalId });
  expect(resumed.ok && resumed.value.decision).toBe("expired");
  expect((await typesOf(deps, lapsed.owner, lapsed.roomId)).slice(-2)).toEqual(["approval.expired", "run.working"]);
});

// fails if: the approved action calls the server more than once, run twice at once and again after, or with other
// arguments than the request's
it("the approved action calls the server once with the request's arguments, however many times it runs", async () => {
  const { deps, linear } = await withLinear();
  const run = await pendingApproval(deps, linear);
  expect(codeOf(await decide(deps, run.member, run))).toBe("ok");
  const resumed = await resumeAfterDecision(deps, run.owner, { runId: run.runId, approvalId: run.approvalId });
  expect(resumed.ok && resumed.value.decision).toBe("approved");
  const input = { runId: run.runId, approvalId: run.approvalId, permissionsVersion: run.permissionsVersion };

  const [first, second] = await Promise.all([
    executeAction(deps, run.owner, input),
    executeAction(deps, run.owner, input),
  ]);
  const third = await executeAction(deps, run.owner, input);

  expect(linear.calls).toEqual([{ operation: "create_issue", args: ISSUE }]);
  // Only the execution that called the server has what it answered; the others tell how the action ended, or that
  // it is under way.
  const answered = [first, second, third].filter((each) => each.ok && each.value.result.includes('"ENG-2"'));
  expect(answered).toHaveLength(1);
  expect(third.ok && third.value.status).toBe("executed");
  expect((await typesOf(deps, run.owner, run.roomId)).filter((type) => type === "action.finished")).toHaveLength(1);
});

// fails if (#1401): a run resumed after its approval acts by the name it asked for instead of by the approval's Tool, so
// another Tool of the same service, created and retired meanwhile, takes the action to another account
it("the approved action runs on the approval's Tool, though another Linear Tool came and left meanwhile", async () => {
  const ours = await startFakeLinearMcpServer(TOKEN);
  linear = ours;
  const other = await startFakeLinearMcpServer("lin_api_other-account");
  onTestFinished(() => other.close());
  const deps = makeTestDeps({ toolServer: toolServerFor(ours, other) });
  const run = await pendingApproval(deps, ours);
  const second = await linearTool(deps, run.owner, other, {
    token: "lin_api_other-account",
    accountName: "bot@globex.test",
  });
  const retired = await retireTool(deps, run.owner, { toolId: second });
  if (!retired.ok) throw new Error(retired.error.code);
  await linearTool(deps, run.owner, other, { token: "lin_api_other-account", accountName: "bot@globex.test" });

  expect(codeOf(await decide(deps, run.member, run))).toBe("ok");
  const resumed = await resumeAfterDecision(deps, run.owner, { runId: run.runId, approvalId: run.approvalId });
  expect(resumed.ok && resumed.value.decision).toBe("approved");
  const executed = await executeAction(deps, run.owner, {
    runId: run.runId,
    approvalId: run.approvalId,
    permissionsVersion: run.permissionsVersion,
  });

  expect(executed.ok && executed.value.status).toBe("executed");
  expect(ours.calls).toEqual([{ operation: "create_issue", args: ISSUE }]);
  expect(other.calls).toEqual([]);
});

// fails if: the action runs once the Collection of the Tool's audience was unlinked from the Room between the approval
// and the execution (E5)
it("unlinking the Tool's audience after the approval leaves the action not allowed, and nothing is called", async () => {
  const { deps, linear } = await withLinear();
  const run = await pendingApproval(deps, linear);
  expect(codeOf(await decide(deps, run.member, run))).toBe("ok");
  await resumeAfterDecision(deps, run.owner, { runId: run.runId, approvalId: run.approvalId });
  await roomAgentsForget(deps, run.owner, run.roomId, run.collectionId);

  const executed = await executeAction(deps, run.owner, {
    runId: run.runId,
    approvalId: run.approvalId,
    permissionsVersion: run.permissionsVersion,
  });

  expect(executed.ok && executed.value.status).toBe("not_allowed");
  expect(linear.calls).toEqual([]);
  expect((await typesOf(deps, run.owner, run.roomId)).at(-1)).toBe("action.finished");
});

// fails if: a decision whose run may not have heard it is never told again, or one the run went on with, or one too
// recent to be lost, is told again (E5 of epic #4)
it("the sweep tells again the runs still waiting for a decision taken a while ago, from every workspace", async () => {
  const { deps, linear } = await withLinear();
  const waiting = await pendingApproval(deps, linear);
  const goneOn = await pendingApproval(deps, linear, 60_000, { owner: bob, member: cal });
  const recent = await pendingApproval(deps, linear, 60_000, {
    owner: { subject: "google-dan", email: "dan@initech.test", name: "Dan" },
    member: olga,
  });
  const later = (ms: number) => ({ ...deps, clock: { now: () => new Date(deps.clock.now().getTime() + ms) } });
  expect(codeOf(await decide(deps, waiting.member, waiting))).toBe("ok");
  expect(codeOf(await decide(deps, goneOn.member, goneOn, "decline"))).toBe("ok");
  await resumeAfterDecision(deps, goneOn.owner, { runId: goneOn.runId, approvalId: goneOn.approvalId });
  expect(codeOf(await decide(later(30_000), recent.member, recent))).toBe("ok");
  deps.runLauncher.decisions.splice(0);

  const told = await resendUnheardDecisions(later(30_000), { decidedForMs: 10_000 });

  expect(told).toBe(1);
  expect(deps.runLauncher.decisions).toEqual([{ runId: waiting.runId, approvalId: waiting.approvalId }]);
});

// fails if: the execution does not check again the version of the Room's permissions the generation that asked began
// with, and calls the server after the Room's permissions moved, though the Tool is still allowed (E5, gates of epic #3)
it("a change of the Room's permissions after the approval leaves the action not allowed, though the Tool still applies", async () => {
  const { deps, linear } = await withLinear();
  const run = await pendingApproval(deps, linear);
  expect(codeOf(await decide(deps, run.member, run))).toBe("ok");
  await resumeAfterDecision(deps, run.owner, { runId: run.runId, approvalId: run.approvalId });
  // A second Collection, which Bea may read: the Room's permissions move, the Tool's audience stays in the Room.
  const dataSourceId = deps.libraryIndex.addDataSource(run.owner.workspaceId, { name: "Design wiki", kind: "notion" });
  const design = await createCollection(deps, run.owner, { name: "Design", items: [{ dataSourceId }] });
  if (!design.ok) throw new Error(design.error.code);
  expect(codeOf(await grantAccess(deps, run.owner, { collectionId: design.value.id, userId: run.member.userId }))).toBe(
    "ok",
  );
  await roomAgentsKnow(deps, run.owner, run.roomId, design.value.id);

  const executed = await executeAction(deps, run.owner, {
    runId: run.runId,
    approvalId: run.approvalId,
    permissionsVersion: run.permissionsVersion,
  });

  expect(executed.ok && executed.value.status).toBe("not_allowed");
  expect(linear.calls).toEqual([]);
});

// fails if: the execution calls the server with arguments whose hash is not the approval's: what was approved is not
// what would run
it("an approval whose arguments' hash is not its request's runs nothing", async () => {
  const { deps, linear } = await withLinear();
  const run = await pendingApproval(deps, linear);
  expect(codeOf(await decide(deps, run.member, run))).toBe("ok");
  await resumeAfterDecision(deps, run.owner, { runId: run.runId, approvalId: run.approvalId });
  await testWorker().db.$client.query("update approval set args_hash = $1 where id = $2", [
    "0".repeat(64),
    run.approvalId,
  ]);

  await expect(
    executeAction(deps, run.owner, {
      runId: run.runId,
      approvalId: run.approvalId,
      permissionsVersion: run.permissionsVersion,
    }),
  ).rejects.toThrow("An approval's arguments do not match its request");
  expect(linear.calls).toEqual([]);
});

// fails if: an execution interrupted while it calls the server ends as it would have, and answers otherwise than the
// approval's record and the Room's log (the review's first round of #447)
it("an action interrupted while it runs stays interrupted, and the execution answers as the record does", async () => {
  const { deps, linear } = await withLinear();
  const real = toolServerFor(linear);
  const reached = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const held = {
    ...deps,
    toolServer: {
      ...real,
      callOperation: async (...call: Parameters<typeof real.callOperation>) => {
        reached.resolve();
        await release.promise;
        return real.callOperation(...call);
      },
    },
  };
  const run = await pendingApproval(deps, linear);
  expect(codeOf(await decide(deps, run.member, run))).toBe("ok");
  await resumeAfterDecision(deps, run.owner, { runId: run.runId, approvalId: run.approvalId });

  const executing = executeAction(held, run.owner, {
    runId: run.runId,
    approvalId: run.approvalId,
    permissionsVersion: run.permissionsVersion,
  });
  await reached.promise;
  const interrupted = await interruptAction(deps, run.owner, { runId: run.runId, approvalId: run.approvalId });
  release.resolve();
  const executed = await executing;

  expect(interrupted.ok && interrupted.value.status).toBe("interrupted");
  expect(executed.ok && executed.value.status).toBe("interrupted");
  const log = await listRoomEvents(deps, run.owner, { roomId: run.roomId, limit: 100 });
  if (!log.ok) throw new Error(log.error.code);
  const finished = log.value.events.flatMap((event) =>
    event.type === "action.finished" ? [event.payload.status] : [],
  );
  expect(finished).toEqual(["interrupted"]);
});

// fails if: the execution calls the server though its compare-and-set to executing returned no row, because an
// interruption came after it read the approval and before it began (the review's first round of #447)
it("an interruption that comes after the execution read the approval, before it began, stands, and nothing is called", async () => {
  const { deps, linear } = await withLinear();
  const run = await pendingApproval(deps, linear);
  expect(codeOf(await decide(deps, run.member, run))).toBe("ok");
  await resumeAfterDecision(deps, run.owner, { runId: run.runId, approvalId: run.approvalId });

  // The approval's row held: the execution reads it, checks the Room, and waits at its compare-and-set, while the
  // interruption moves the row, with the machine's own writer, in the transaction that holds it.
  const executing = await deps.db.transaction(async (tx) => {
    await tx.execute(sql`select id from approval where id = ${run.approvalId} for update`);
    const started = await startAndWait(1, () =>
      executeAction(deps, run.owner, {
        runId: run.runId,
        approvalId: run.approvalId,
        permissionsVersion: run.permissionsVersion,
      }),
    );
    const moved = await transitionApproval(tx, run.owner, {
      approvalId: run.approvalId,
      from: "approved",
      to: "interrupted",
    });
    expect(moved.moved && moved.approval.status).toBe("interrupted");
    return started;
  });
  const executed = await executing.pending;

  expect(executed.ok && executed.value.status).toBe("interrupted");
  expect(linear.calls).toEqual([]);
});

// fails if: the deadline is checked with the time read before the Room's lock, so a decision that waited on the lock
// past the approval's time decides it (the review's first round of #447)
it("a decision that gets the Room's lock past the approval's time is refused as expired", async () => {
  const { deps, linear } = await withLinear();
  const run = await pendingApproval(deps, linear, 3_600_000);
  let shiftMs = 0;
  const shifted = { ...deps, clock: { now: () => new Date(deps.clock.now().getTime() + shiftMs) } };

  const racing = await holdingRoom(run.roomId, async () => {
    const started = await startAndWait(1, () => decide(shifted, run.member, run));
    shiftMs = 3_600_001;
    return started;
  });

  expect(codeOf(await racing.pending)).toBe("approval_expired");
  expect(deps.runLauncher.decisions).toEqual([]);
});

// fails if: a decision whose eventId is another approval's decision is taken as a resend of it, answers success and
// tells the run of an approval still pending (the review's first round of #447)
it("deciding with the eventId of another approval's decision is refused, and that approval stays pending", async () => {
  const { deps, linear } = await withLinear();
  const run = await pendingApproval(deps, linear);
  const eventId = randomUUID();
  const first = await decideApproval(deps, run.member, { ...run, eventId, decision: "approve" });
  expect(codeOf(first)).toBe("ok");
  await resumeAfterDecision(deps, run.owner, { runId: run.runId, approvalId: run.approvalId });
  const second = await requestApproval(deps, run.owner, {
    runId: run.runId,
    park: 2,
    permissionsVersion: run.permissionsVersion,
    action: run.action,
    ttlMs: 60_000,
  });
  if (!second.ok || second.value.kind !== "requested") throw new Error("the second approval was not requested");
  const next = { roomId: run.roomId, approvalId: second.value.approvalId };
  deps.runLauncher.decisions.splice(0);

  const reused = await decideApproval(deps, run.member, { ...next, eventId, decision: "approve" });

  expect(codeOf(reused)).toBe("event_id_conflict");
  expect(deps.runLauncher.decisions).toEqual([]);
  expect(codeOf(await decide(deps, run.member, next))).toBe("ok");
});

const finishedStatuses = async (deps: TestDeps, auth: AuthContext, roomId: string) => {
  const log = await listRoomEvents(deps, auth, { roomId, limit: 100 });
  if (!log.ok) throw new Error(log.error.code);
  return log.value.events.flatMap((event) => (event.type === "action.finished" ? [event.payload.status] : []));
};

// fails if: an execution refused by the Room's checks answers and tells the Room `not_allowed` though its
// compare-and-set lost to an interruption, and the record stays `interrupted` (the review's second round of #447)
it("an interruption that comes while a refused execution waits to record it stands, and both the answer and the Room say interrupted", async () => {
  const { deps, linear } = await withLinear();
  const run = await pendingApproval(deps, linear);
  expect(codeOf(await decide(deps, run.member, run))).toBe("ok");
  await resumeAfterDecision(deps, run.owner, { runId: run.runId, approvalId: run.approvalId });
  await roomAgentsForget(deps, run.owner, run.roomId, run.collectionId);

  // The approval's row held: the execution finds the Tool's audience gone and waits at its move to not_allowed, while
  // the holder marks the approval interrupted, as an interruption does.
  const executing = await deps.db.transaction(async (tx) => {
    await tx.execute(sql`select id from approval where id = ${run.approvalId} for update`);
    const started = await startAndWait(1, () =>
      executeAction(deps, run.owner, {
        runId: run.runId,
        approvalId: run.approvalId,
        permissionsVersion: run.permissionsVersion,
      }),
    );
    await tx.execute(sql`update approval set status = 'interrupted' where id = ${run.approvalId}`);
    return started;
  });
  const executed = await executing.pending;

  expect(executed.ok && executed.value.status).toBe("interrupted");
  expect((await findApproval(deps.db, run.owner, run.approvalId))?.status).toBe("interrupted");
  expect(await finishedStatuses(deps, run.owner, run.roomId)).toEqual(["interrupted"]);
  expect(linear.calls).toEqual([]);
});

// fails if: the interruption moves the approval by two compare-and-sets, so one queued behind the execution's move to
// executing misses both, answers interrupted, and the action ends executed (the review's second round of #447)
it("an interruption queued behind the execution's start stands, though the Tool was called, and its answer is not used", async () => {
  const { deps, linear } = await withLinear();
  const real = toolServerFor(linear);
  const release = Promise.withResolvers<void>();
  const held = {
    ...deps,
    toolServer: {
      ...real,
      callOperation: async (...call: Parameters<typeof real.callOperation>) => {
        await release.promise;
        return real.callOperation(...call);
      },
    },
  };
  const run = await pendingApproval(deps, linear);
  expect(codeOf(await decide(deps, run.member, run))).toBe("ok");
  await resumeAfterDecision(deps, run.owner, { runId: run.runId, approvalId: run.approvalId });

  // The approval's row held: the execution queues first at its move to executing, the interruption after it.
  const racing = await deps.db.transaction(async (tx) => {
    await tx.execute(sql`select id from approval where id = ${run.approvalId} for update`);
    const execution = await startAndWait(1, () =>
      executeAction(held, run.owner, {
        runId: run.runId,
        approvalId: run.approvalId,
        permissionsVersion: run.permissionsVersion,
      }),
    );
    const interruption = await startAndWait(2, () =>
      interruptAction(deps, run.owner, { runId: run.runId, approvalId: run.approvalId }),
    );
    return { execution, interruption };
  });
  const interrupted = await racing.interruption.pending;
  release.resolve();
  const executed = await racing.execution.pending;

  expect(interrupted.ok && interrupted.value.status).toBe("interrupted");
  expect(executed.ok && executed.value).toEqual({
    status: "interrupted",
    result:
      "This action was interrupted while the Tool was called: the Tool may have done it, its answer is not used, and it will not be tried again.",
  });
  expect(linear.calls).toEqual([{ operation: "create_issue", args: ISSUE }]);
  expect((await findApproval(deps.db, run.owner, run.approvalId))?.status).toBe("interrupted");
  expect(await finishedStatuses(deps, run.owner, run.roomId)).toEqual(["interrupted"]);
});

/** #493: whether each `action.finished` of the Room says the Tool was called before an interruption. */
const toolCalledOf = async (deps: TestDeps, auth: AuthContext, roomId: string) => {
  const log = await listRoomEvents(deps, auth, { roomId, limit: 100 });
  if (!log.ok) throw new Error(log.error.code);
  return log.value.events.flatMap((event) =>
    event.type === "action.finished" ? [[event.payload.status, event.payload.toolCalled]] : [],
  );
};

/** #493: an approved action, ready to be executed. */
async function approved(deps: TestDeps, linear: FakeLinearMcpServer) {
  const run = await pendingApproval(deps, linear);
  expect(codeOf(await decide(deps, run.member, run))).toBe("ok");
  await resumeAfterDecision(deps, run.owner, { runId: run.runId, approvalId: run.approvalId });
  return run;
}

/** #493: the record of an interruption whose worker died before it told the Room. */
const interruptedSilently = (deps: TestDeps, auth: AuthContext, approvalId: string, from: "approved" | "executing") =>
  deps.db.transaction((tx) => transitionApproval(tx, auth, { approvalId, from, to: "interrupted" }));

// fails if: an interruption of an action never begun says the Tool was called, or says nothing of it (#493)
it("an interruption before the call tells the Room the Tool was not called", async () => {
  const { deps, linear } = await withLinear();
  const run = await approved(deps, linear);

  await interruptAction(deps, run.owner, { runId: run.runId, approvalId: run.approvalId });

  expect(await toolCalledOf(deps, run.owner, run.roomId)).toEqual([["interrupted", false]]);
  expect(linear.calls).toEqual([]);
});

// fails if: an interruption that comes while the Tool is called does not tell the Room the Tool was called (#493)
it("an interruption during the call tells the Room the Tool was called", async () => {
  const { deps, linear } = await withLinear();
  const real = toolServerFor(linear);
  const reached = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const held = {
    ...deps,
    toolServer: {
      ...real,
      callOperation: async (...call: Parameters<typeof real.callOperation>) => {
        reached.resolve();
        await release.promise;
        return real.callOperation(...call);
      },
    },
  };
  const run = await approved(deps, linear);
  const executing = executeAction(held, run.owner, {
    runId: run.runId,
    approvalId: run.approvalId,
    permissionsVersion: run.permissionsVersion,
  });
  await reached.promise;

  await interruptAction(deps, run.owner, { runId: run.runId, approvalId: run.approvalId });
  release.resolve();
  await executing;

  expect(await toolCalledOf(deps, run.owner, run.roomId)).toEqual([["interrupted", true]]);
});

// fails if: an execution that finds its action interrupted while it ran, the interruption's worker gone before it told
// the Room, does not say whether its call reached the Tool (#493)
it.each([
  ["reached the Tool", true],
  ["never reached it, the vault being down", false],
])("an execution interrupted while its call %s tells the Room so", async (_, toolCalled) => {
  const { deps, linear } = await withLinear();
  const reached = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const held = {
    ...deps,
    toolTokens: {
      readToolToken: async (...read: Parameters<typeof deps.toolTokens.readToolToken>) => {
        reached.resolve();
        await release.promise;
        return toolCalled ? deps.toolTokens.readToolToken(...read) : err({ code: "vault_unavailable" as const });
      },
    },
  };
  const run = await approved(deps, linear);
  const executing = executeAction(held, run.owner, {
    runId: run.runId,
    approvalId: run.approvalId,
    permissionsVersion: run.permissionsVersion,
  });
  await reached.promise;

  await interruptedSilently(deps, run.owner, run.approvalId, "executing");
  release.resolve();
  await executing;

  expect(await toolCalledOf(deps, run.owner, run.roomId)).toEqual([["interrupted", toolCalled]]);
});

// fails if: an end told by whoever only finds it recorded claims to know whether the Tool was called (#493)
it("an interruption told by an execution that only found it recorded does not say whether the Tool was called", async () => {
  const { deps, linear } = await withLinear();
  const run = await approved(deps, linear);
  await interruptedSilently(deps, run.owner, run.approvalId, "approved");

  await executeAction(deps, run.owner, {
    runId: run.runId,
    approvalId: run.approvalId,
    permissionsVersion: run.permissionsVersion,
  });

  expect(await toolCalledOf(deps, run.owner, run.roomId)).toEqual([["interrupted", undefined]]);
});
