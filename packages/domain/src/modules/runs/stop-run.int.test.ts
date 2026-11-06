import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { type FakeLinearMcpServer, startFakeLinearMcpServer } from "../../testing/fake-linear-mcp-server.ts";
import { collectionInRoom } from "../../testing/library.ts";
import { holdingRoom, lockWaiters } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { memberOfRoom, roomWithAgent } from "../../testing/runs.ts";
import { giveAtlasTools, linearTool, toolServerFor } from "../../testing/tools.ts";
import { testWorker } from "../../testing/worker.ts";
import { listRoomEvents, listRunStopEntries, type RoomEvent } from "../rooms/index.ts";
import { beginGeneration } from "./begin-generation.ts";
import { changeRunState } from "./change-run-state.ts";
import { decideApproval } from "./decide-approval.ts";
import { endStoppedRun } from "./end-stopped-run.ts";
import { executeAction } from "./execute-action.ts";
import { postRunReply } from "./post-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";
import { requestApproval } from "./request-approval.ts";
import { resumeAfterDecision } from "./resume-after-decision.ts";
import { findRun } from "./runs.repo.ts";
import { startRunWorking } from "./start-run-working.ts";
import { stopRun } from "./stop-run.ts";

// #387: an active member of the Room stops a run or removes it from the queue, against Postgres and, for the actions,
// the fake Linear on the network through the real MCP client. The run's workflow is the worker's (stop.wf.test.ts).

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const cal = { subject: "google-cal", email: "cal@acme.test", name: "Cal" };
const olga = { subject: "google-olga", email: "olga@acme.test", name: "Olga" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };
const dan = { subject: "google-dan", email: "dan@globex.test", name: "Dan" };
const eva = { subject: "google-eva", email: "eva@initech.test", name: "Eva" };
const fay = { subject: "google-fay", email: "fay@initech.test", name: "Fay" };
const TOKEN = "lin_api_dedicated-account";
const ISSUE = { title: "Checkout fails on Safari", team: "ENG" };

let linear: FakeLinearMcpServer | undefined;
afterEach(async () => {
  await linear?.close();
  linear = undefined;
});

type People = { owner: typeof ada; member: typeof bea };

/**
 * Ada's Room with Atlas, Bea an active member of it, and a run queued for Ada's request. `beforeMember` runs before Bea
 * joins: what is linked to the Room then is not a question of her access.
 */
async function queuedRun(
  deps: TestDeps,
  people: People = { owner: ada, member: bea },
  beforeMember?: (room: { owner: AuthContext; roomId: string; agentId: string }) => Promise<void>,
) {
  const room = await roomWithAgent(deps, people.owner, "@Atlas file the Safari bug");
  await beforeMember?.(room);
  const member = await memberOfRoom(deps, room.owner, room.roomId, people.member);
  const [queued] = await queueRuns(deps, room.owner, {
    roomId: room.roomId,
    triggerSeq: room.requestSeq,
    agentIds: [room.agentId],
  });
  if (!queued) throw new Error("no run was queued");
  return { ...room, member, runId: queued.runId };
}

/** The run of `queuedRun`, working on its first generation. */
async function workingRun(deps: TestDeps, people?: People, beforeMember?: Parameters<typeof queuedRun>[2]) {
  const run = await queuedRun(deps, people, beforeMember);
  const working = await changeRunState(deps, run.owner, { runId: run.runId, status: "working" });
  if (!working.ok) throw new Error(working.error.code);
  const begun = await beginGeneration(deps, run.owner, { runId: run.runId });
  if (!begun.ok) throw new Error(begun.error.code);
  return { ...run, permissionsVersion: begun.value.permissionsVersion };
}

/** The working run with Atlas given the Linear Tool, and its request for `create_issue` waiting in the Room. */
async function awaitingRun() {
  linear = await startFakeLinearMcpServer(TOKEN);
  const deps = makeTestDeps({ toolServer: toolServerFor(linear) });
  const server = linear;
  let toolId = "";
  const run = await workingRun(deps, undefined, async (room) => {
    const { collectionId } = await collectionInRoom(deps, room.owner, room.roomId, {
      name: "Engineering",
      source: { name: "Engineering wiki", kind: "notion" },
      documents: [],
    });
    toolId = await linearTool(deps, room.owner, server, { token: TOKEN, audienceCollectionId: collectionId });
    await giveAtlasTools(deps, room.owner, room.agentId, [toolId]);
  });
  const { permissionsVersion } = run;
  const ask = async (park: number) => {
    const asked = await requestApproval(deps, run.owner, {
      runId: run.runId,
      park,
      permissionsVersion,
      action: { toolId, toolName: "Linear", operation: "create_issue", args: ISSUE },
      ttlMs: 60_000,
    });
    if (!asked.ok || asked.value.kind !== "requested") throw new Error("the approval was not requested");
    return asked.value.approvalId;
  };
  const approvalId = await ask(1);
  return { deps, linear: server, run, approvalId, ask };
}

const stop = (deps: TestDeps, auth: AuthContext, run: { roomId: string; runId: string }, eventId = randomUUID()) =>
  stopRun(deps, auth, { roomId: run.roomId, runId: run.runId, eventId });

const codeOf = (result: { ok: boolean; error?: { code: string } }) => (result.ok ? "ok" : result.error?.code);

async function eventsOf(deps: TestDeps, auth: AuthContext, roomId: string): Promise<RoomEvent[]> {
  const log = await listRoomEvents(deps, auth, { roomId, limit: 100 });
  if (!log.ok) throw new Error(log.error.code);
  return log.value.events;
}

/** The run's last state in the Room, without its ids. */
async function lastState(deps: TestDeps, auth: AuthContext, roomId: string) {
  const states = (await eventsOf(deps, auth, roomId)).flatMap((event) => {
    if (event.type !== "run.state_changed") return [];
    const { runId: _run, agentId: _agent, triggerSeq: _trigger, ...state } = event.payload;
    return [state];
  });
  return states.at(-1);
}

// fails if: a run removed from the queue keeps its place, works when its turn comes, or the Room and the log of audit
// do not say who removed it (P10, E12)
it("removing a queued run cancels it with who removed it, and it never starts working", async () => {
  const deps = makeTestDeps();
  const run = await queuedRun(deps);

  const removed = await stop(deps, run.member, run);

  expect(removed).toEqual({ ok: true, value: { outcome: "removed_from_queue", stoppedFrom: "queued" } });
  expect(await lastState(deps, run.owner, run.roomId)).toEqual({
    status: "cancelled",
    reason: "removed_from_queue",
    requestedBy: run.owner.userId,
    stoppedBy: run.member.userId,
  });
  expect(await startRunWorking(deps, run.owner, { runId: run.runId })).toEqual({ ok: true, value: { removed: true } });
  expect(await findRun(deps.db, run.owner, run.runId)).toMatchObject({
    status: "cancelled",
    outcome: "removed_from_queue",
  });
  expect(await listRunStopEntries(deps.db, run.owner, run.runId)).toEqual([
    { actorId: run.member.userId, roomId: run.roomId },
  ]);
  expect(deps.runLauncher.stops).toEqual([]);
});

// fails if: stopping a working run ends it before it hears, posts, or does not tell the run, or a second stop or a
// resend records another one (P10, E8)
it("stopping a working run records who, tells the run, and a second stop or a resend records nothing more", async () => {
  const deps = makeTestDeps();
  const run = await workingRun(deps);
  const eventId = randomUUID();

  const stopped = await stop(deps, run.member, run, eventId);
  const resent = await stop(deps, run.member, run, eventId);
  const again = await stop(deps, run.owner, run);

  expect(stopped).toEqual({ ok: true, value: { outcome: "stopped", stoppedFrom: "working" } });
  expect(resent).toEqual({ ok: true, value: { outcome: "stopped" } });
  expect(again).toEqual({ ok: true, value: { outcome: "stopped" } });
  expect(await findRun(deps.db, run.owner, run.runId)).toMatchObject({
    status: "working",
    stoppedBy: run.member.userId,
  });
  expect(deps.runLauncher.stops).toEqual([run.runId, run.runId, run.runId]);
  expect(await listRunStopEntries(deps.db, run.owner, run.runId)).toEqual([
    { actorId: run.member.userId, roomId: run.roomId },
  ]);
});

// fails if: a stopped run's reply enters the Room because its workflow did not hear the stop in time, or the run
// does not end stopped (P10: "nothing of the reply is posted")
it("the reply of a run stopped before its post is not posted, and the run ends stopped with no action", async () => {
  const deps = makeTestDeps();
  const run = await workingRun(deps);
  expect(codeOf(await stop(deps, run.member, run))).toBe("ok");

  const posted = await postRunReply(deps, run.owner, {
    runId: run.runId,
    text: "canary-387 the reply",
    permissionsVersion: run.permissionsVersion,
  });

  expect(posted).toEqual({ ok: true, value: { outcome: "stopped", resent: false } });
  const events = await eventsOf(deps, run.owner, run.roomId);
  expect(events.filter((event) => event.type === "message.posted" && event.author.type === "agent")).toEqual([]);
  expect(await lastState(deps, run.owner, run.roomId)).toEqual({
    status: "cancelled",
    reason: "stopped",
    requestedBy: run.owner.userId,
    stoppedBy: run.member.userId,
    actions: [],
  });
});

// fails if: a stopped run's request for an approval enters the Room because its workflow did not hear the stop in time
it("a request for an approval of a stopped run is not written, and the run ends stopped", async () => {
  const { deps, run, ask } = await awaitingRun();
  const decided = await decideApproval(deps, run.member, {
    roomId: run.roomId,
    approvalId: (await findApprovalOf(deps, run)).id,
    eventId: randomUUID(),
    decision: "decline",
  });
  expect(codeOf(decided)).toBe("ok");
  await resumeAfterDecision(deps, run.owner, { runId: run.runId, approvalId: (await findApprovalOf(deps, run)).id });
  expect(codeOf(await stop(deps, run.member, run))).toBe("ok");

  await expect(ask(2)).rejects.toThrow("the approval was not requested");

  const requests = (await eventsOf(deps, run.owner, run.roomId)).filter((event) => event.type === "approval.requested");
  expect(requests).toHaveLength(1);
  expect(await lastState(deps, run.owner, run.roomId)).toMatchObject({ status: "cancelled", reason: "stopped" });
});

// fails if: the pending request of a stopped run stays pending, its cancellation does not say who stopped the run, or
// a decision after the stop is taken (P10)
it("stopping a run that waits for a decision cancels the request, and deciding it after is refused", async () => {
  const { deps, linear, run, approvalId } = await awaitingRun();
  expect(await stop(deps, run.member, run)).toEqual({
    ok: true,
    value: { outcome: "stopped", stoppedFrom: "awaiting_approval" },
  });

  const ended = await endStoppedRun(deps, run.owner, { runId: run.runId });
  const late = await decideApproval(deps, run.owner, {
    roomId: run.roomId,
    approvalId,
    eventId: randomUUID(),
    decision: "approve",
  });

  expect(ended).toEqual({ ok: true, value: { outcome: "stopped", resent: false } });
  expect(codeOf(late)).toBe("approval_not_pending");
  const events = await eventsOf(deps, run.owner, run.roomId);
  const cancelled = events.find((event) => event.type === "approval.cancelled");
  expect(cancelled?.payload).toEqual({ approvalId, runId: run.runId, stoppedBy: run.member.userId });
  expect(await lastState(deps, run.owner, run.roomId)).toEqual({
    status: "cancelled",
    reason: "stopped",
    requestedBy: run.owner.userId,
    stoppedBy: run.member.userId,
    actions: [],
  });
  expect(linear.calls).toEqual([]);
  expect(await endStoppedRun(deps, run.owner, { runId: run.runId })).toEqual({
    ok: true,
    value: { outcome: "stopped", resent: true },
  });
});

// fails if: the actions a stopped run had executed are not in its event, or one that was not executed is (P10)
it("a run stopped after an action it executed lists that action, by the name its request had", async () => {
  const { deps, linear, run, approvalId } = await awaitingRun();
  const decided = await decideApproval(deps, run.member, {
    roomId: run.roomId,
    approvalId,
    eventId: randomUUID(),
    decision: "approve",
  });
  expect(codeOf(decided)).toBe("ok");
  await resumeAfterDecision(deps, run.owner, { runId: run.runId, approvalId });
  const executed = await executeAction(deps, run.owner, {
    runId: run.runId,
    approvalId,
    permissionsVersion: run.permissionsVersion,
  });
  expect(executed.ok && executed.value.status).toBe("executed");
  expect(codeOf(await stop(deps, run.member, run))).toBe("ok");

  await endStoppedRun(deps, run.owner, { runId: run.runId });

  expect(linear.calls).toEqual([{ operation: "create_issue", args: ISSUE }]);
  expect(await lastState(deps, run.owner, run.roomId)).toEqual({
    status: "cancelled",
    reason: "stopped",
    requestedBy: run.owner.userId,
    stoppedBy: run.member.userId,
    actions: [{ approvalId, toolName: "Linear", operation: "create_issue" }],
  });
});

// fails if: a person who may not stop a run does, or learns more than the Room lets them: an Owner who only reads is
// refused, and who does not read the Room, a suspended member, or a person of another workspace, finds nothing
it("only an active member stops: an Owner reading is refused, and who does not read the Room finds nothing", async () => {
  const deps = makeTestDeps();
  const run = await workingRun(deps);
  const reader = (await personIn(deps, run.owner.workspaceId, olga, "owner")).auth;
  const outsider = (await personIn(deps, run.owner.workspaceId, cal, "member")).auth;
  const stranger = (await ownerOfNewWorkspace(deps, bob, "Globex")).auth;
  await testWorker().db.$client.query(
    "update room_member set status = 'suspended', suspended_at = now() where room_id = $1 and user_id = $2",
    [run.roomId, run.member.userId],
  );

  expect(codeOf(await stop(deps, reader, run))).toBe("cannot_stop_run");
  expect(codeOf(await stop(deps, outsider, run))).toBe("room_not_found");
  expect(codeOf(await stop(deps, run.member, run))).toBe("room_not_found");
  expect(codeOf(await stop(deps, stranger, run))).toBe("room_not_found");
  expect((await findRun(deps.db, run.owner, run.runId))?.stoppedBy).toBeNull();
  expect(deps.runLauncher.stops).toEqual([]);
  expect(await listRunStopEntries(deps.db, run.owner, run.runId)).toEqual([]);
});

// fails if: a run of one workspace is stopped from another, through a Room of the other's with the same shape
it("two workspaces do not see each other's runs: a run of one is not found from the other's Room", async () => {
  const deps = makeTestDeps();
  const ours = await workingRun(deps);
  const theirs = await workingRun(deps, { owner: bob, member: dan });

  expect(codeOf(await stop(deps, theirs.owner, { roomId: theirs.roomId, runId: ours.runId }))).toBe("run_not_found");
  expect(codeOf(await stop(deps, theirs.owner, ours))).toBe("room_not_found");
  expect((await findRun(deps.db, ours.owner, ours.runId))?.stoppedBy).toBeNull();
});

// fails if: a finished run is stopped, or a resend of a stop that ended its run is refused as if it never happened
it("a finished run is not stoppable, though the resend of the stop that ended it answers as it did", async () => {
  const deps = makeTestDeps();
  const run = await workingRun(deps);
  const eventId = randomUUID();
  expect(codeOf(await stop(deps, run.member, run, eventId))).toBe("ok");
  await endStoppedRun(deps, run.owner, { runId: run.runId });
  const done = await workingRun(deps, { owner: eva, member: fay });
  await postRunReply(deps, done.owner, {
    runId: done.runId,
    text: "Done.",
    permissionsVersion: done.permissionsVersion,
  });

  expect(codeOf(await stop(deps, done.member, done))).toBe("run_not_stoppable");
  expect(codeOf(await stop(deps, run.owner, run))).toBe("run_not_stoppable");
  expect(await stop(deps, run.member, run, eventId)).toEqual({ ok: true, value: { outcome: "stopped" } });
  expect(codeOf(await stop(deps, run.owner, run, eventId))).toBe("event_id_conflict");
});

// fails if: a run removed from the queue while its schedule starts it both works and stays removed: of the two, one
// wins under the Room's lock
it("removing a run as it starts working: either it never works, or it works and is stopped instead", async () => {
  const deps = makeTestDeps();
  const run = await queuedRun(deps);

  const racing = await holdingRoom(run.roomId, async () => {
    const both = Promise.all([stop(deps, run.member, run), startRunWorking(deps, run.owner, { runId: run.runId })]);
    // The barrier: both wait on the Room's row before either reads the run under it.
    await expect.poll(lockWaiters, { timeout: 5_000, interval: 10 }).toBeGreaterThanOrEqual(2);
    return { both };
  });
  const [stopped, started] = await racing.both;

  const record = await findRun(deps.db, run.owner, run.runId);
  if (started.ok && started.value.removed) {
    expect(stopped.ok && stopped.value.outcome).toBe("removed_from_queue");
    expect(record).toMatchObject({ status: "cancelled", outcome: "removed_from_queue" });
  } else {
    expect(stopped.ok && stopped.value.outcome).toBe("stopped");
    expect(record).toMatchObject({ status: "working", stoppedBy: run.member.userId });
  }
});

async function findApprovalOf(deps: TestDeps, run: { owner: AuthContext; roomId: string }) {
  const requested = (await eventsOf(deps, run.owner, run.roomId)).find((event) => event.type === "approval.requested");
  if (requested?.type !== "approval.requested") throw new Error("no approval.requested");
  return { id: requested.payload.approvalId };
}

// fails if: an accepted stop permits the approved action to start, or loses to a permission refusal at its CAS
it.each([false, true])(
  "a stopped run interrupts its unstarted action even with stale permissions: %s",
  async (stale) => {
    const { deps, linear, run, approvalId } = await awaitingRun();
    expect(
      codeOf(
        await decideApproval(deps, run.member, {
          roomId: run.roomId,
          approvalId,
          eventId: randomUUID(),
          decision: "approve",
        }),
      ),
    ).toBe("ok");
    await resumeAfterDecision(deps, run.owner, { runId: run.runId, approvalId });
    expect(codeOf(await stop(deps, run.member, run))).toBe("ok");
    const result = await executeAction(deps, run.owner, {
      runId: run.runId,
      approvalId,
      permissionsVersion: stale ? run.permissionsVersion + 1 : run.permissionsVersion,
    });
    expect(result.ok && result.value.status).toBe("interrupted");
    expect(linear.calls).toEqual([]);
    const events = await eventsOf(deps, run.owner, run.roomId);
    expect(events.filter((e) => e.type === "action.finished").map((e) => e.payload.status)).toEqual(["interrupted"]);
  },
);

// fails if: the reaction branch publishes after the person stopped the run
it("a stopped run posts no reaction", async () => {
  const deps = makeTestDeps();
  const run = await workingRun(deps);
  expect(codeOf(await stop(deps, run.member, run))).toBe("ok");
  expect(
    await postRunReply(deps, run.owner, { runId: run.runId, text: "🙏", permissionsVersion: run.permissionsVersion }),
  ).toEqual({ ok: true, value: { outcome: "stopped", resent: false } });
  expect((await eventsOf(deps, run.owner, run.roomId)).filter((event) => event.type === "reaction.changed")).toEqual(
    [],
  );
});
