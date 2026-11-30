import { randomUUID } from "node:crypto";
import { type RunRequest, roomScheduleWorkflowId, runWorkflowId } from "@agora/contracts";
import {
  type AuthContext,
  addRoomAgent,
  archiveRoomStoppingRuns,
  createRoom,
  createTemporalRunLauncher,
  decideApproval,
  getWorkspaceRun,
  listRoomEvents,
  postMessage,
  queueRuns,
  type RoomEvent,
  restoreRoom,
} from "@agora/domain";
import {
  collectionInRoom,
  FakeAgentRuntime,
  type FakeLinearMcpServer,
  giveAtlasTools,
  linearTool,
  makeTestDeps,
  roomWithAgent,
  startFakeLinearMcpServer,
  toolServerFor,
} from "@agora/domain/testing";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { runWorkerFor, startTemporal, untilStarted } from "../testing/temporal.ts";

// #440 (decision 4 of epic #437; the working run, the orchestrator's decision on #440): archiving a Room stops every
// run of it not finished as "Stop" does (#387), by who archived it, and so cancels its pending approvals. Against
// Temporal's development server, a faked model and the fake Linear.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const TOKEN = "lin_api_dedicated-account";
const ISSUE = { title: "Checkout fails on Safari", team: "ENG" };
// What the model writes before the archive: it must not reach the Room.
const CANARY = "canary-440-partial-reply";

let env: TestWorkflowEnvironment;
let launcher: ReturnType<typeof createTemporalRunLauncher>;
let linear: FakeLinearMcpServer | undefined;

beforeAll(async () => {
  env = await startTemporal();
  launcher = createTemporalRunLauncher({ address: env.address, namespace: env.namespace ?? "default" });
});

afterEach(async () => {
  await linear?.close();
  linear = undefined;
});

afterAll(async () => {
  await launcher?.close();
  await env?.teardown();
});

const requestOf = (owner: AuthContext, run: { runId: string; agentId: string }, roomId: string): RunRequest => ({
  runId: run.runId,
  roomId,
  agentId: run.agentId,
  workspaceId: owner.workspaceId,
  requestedBy: owner.userId,
  role: owner.role,
});

/**
 * Ada's workspace with Atlas, and her Room "Launch", not the General, which is never archived, with Atlas in it and
 * her request there (`requestSeq`).
 */
async function launchRoom(deps: TestDeps) {
  const { owner, agentId } = await roomWithAgent(deps, ada);
  const created = await createRoom(deps, owner, { name: "Launch" });
  if (!created.ok) throw new Error(created.error.code);
  const roomId = created.value.id;
  const added = await addRoomAgent(deps, owner, { roomId, eventId: randomUUID(), agentId });
  if (!added.ok) throw new Error(added.error.code);
  const posted = await postMessage(deps, owner, { roomId, eventId: randomUUID(), text: "file the Safari bug" });
  if (!posted.ok) throw new Error(posted.error.code);
  return { owner, agentId, roomId, requestSeq: posted.value.event.seq };
}

/** Ada's Room with Atlas, given the Linear Tool with `create_issue` "Needs approval", and a run queued for her request. */
async function roomWithLinear() {
  linear = await startFakeLinearMcpServer(TOKEN);
  const server = linear;
  const deps = makeTestDeps({ toolServer: toolServerFor(server) });
  const { owner, roomId, agentId, requestSeq } = await launchRoom(deps);
  const { collectionId } = await collectionInRoom(deps, owner, roomId, {
    name: "Engineering",
    source: { name: "Engineering wiki", kind: "notion" },
    documents: [],
  });
  const toolId = await linearTool(deps, owner, server, { token: TOKEN, audienceCollectionId: collectionId });
  await giveAtlasTools(deps, owner, agentId, [toolId]);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  return { deps, linear: server, owner, roomId, agentId, request: requestOf(owner, run, roomId) };
}

/** A second request to Atlas, whose run is queued and never launched: it waits in the Room's queue. */
async function anotherQueued(deps: TestDeps, owner: AuthContext, roomId: string, agentId: string) {
  const posted = await postMessage(deps, owner, { roomId, eventId: randomUUID(), text: "and the Firefox one" });
  if (!posted.ok) throw new Error(posted.error.code);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: posted.value.event.seq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  return run.runId;
}

const archive = async (deps: TestDeps, owner: AuthContext, roomId: string) => {
  const archived = await archiveRoomStoppingRuns({ ...deps, runLauncher: launcher }, owner, {
    roomId,
    eventId: randomUUID(),
  });
  if (!archived.ok) throw new Error(archived.error.code);
  return archived.value.event;
};

const eventsOf = async (deps: TestDeps, auth: AuthContext, roomId: string): Promise<RoomEvent[]> => {
  const log = await listRoomEvents(deps, auth, { roomId, limit: 100 });
  if (!log.ok) throw new Error(log.error.code);
  return log.value.events;
};

const agentReplies = (events: RoomEvent[]) =>
  events.flatMap((event) =>
    event.type === "message.posted" && event.author.type === "agent" ? [event.payload.text] : [],
  );

/** The states of `runId` in the Room, without its ids, in the log's order. */
const statesOf = (events: RoomEvent[], runId: string) =>
  events.flatMap((event) => {
    if (event.type !== "run.state_changed" || event.payload.runId !== runId) return [];
    const { runId: _run, agentId: _agent, triggerSeq: _trigger, ...state } = event.payload;
    return [state];
  });

const approvalTrail = (events: RoomEvent[]) =>
  events.flatMap((event) =>
    event.type === "action.finished"
      ? [`action.finished ${event.payload.status}`]
      : event.type.startsWith("approval.")
        ? [event.type]
        : [],
  );

/** The Room's `approval.requested`, once the run wrote it. */
async function requested(deps: TestDeps, auth: AuthContext, roomId: string) {
  let found: Extract<RoomEvent, { type: "approval.requested" }> | undefined;
  await expect
    .poll(
      async () => {
        found = (await eventsOf(deps, auth, roomId)).find((event) => event.type === "approval.requested");
        return found !== undefined;
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  if (!found) throw new Error("no approval.requested");
  return found;
}

const ended = async (request: RunRequest) => {
  await env.client.workflow.getHandle(roomScheduleWorkflowId(request.roomId)).result();
  return env.client.workflow.getHandle(runWorkflowId(request.runId)).result();
};

const statusOf = async (deps: TestDeps, auth: AuthContext, runId: string) => {
  const run = await getWorkspaceRun(deps, auth, { runId });
  return run.ok ? run.value.run.status : run.error.code;
};

// fails if: archiving leaves a queued run to work later or a pending approval to be decided, lets the operation reach
// the Tool's server, does not say what it cancelled, or restoring reopens any of it (#440)
it("archiving cancels a queued run and one waiting for an approval; the operation never runs, and restoring reopens neither", async () => {
  const { deps, linear, owner, roomId, agentId, request } = await roomWithLinear();
  const runtime = new FakeAgentRuntime().willAskApproval("linear_acme__create_issue", ISSUE);
  const worker = await runWorkerFor(env, runtime, { deps });
  let queuedId = "";
  let archived: RoomEvent | undefined;

  const end = await worker.runUntil(async () => {
    await launcher.launch(request);
    await requested(deps, owner, roomId);
    queuedId = await anotherQueued(deps, owner, roomId, agentId);
    archived = await archive(deps, owner, roomId);
    return ended(request);
  });

  expect(end).toEqual({ outcome: "stopped" });
  expect(archived?.type === "room.archived" && archived.payload).toEqual({ cancelled: { runs: 2, approvals: 1 } });
  expect(linear.calls).toEqual([]);
  const events = await eventsOf(deps, owner, roomId);
  expect(approvalTrail(events)).toEqual(["approval.requested", "approval.cancelled"]);
  expect(agentReplies(events)).toEqual([]);
  expect(statesOf(events, request.runId).at(-1)).toEqual({
    status: "cancelled",
    reason: "stopped",
    requestedBy: owner.userId,
    stoppedBy: owner.userId,
    actions: [],
  });
  expect(statesOf(events, queuedId)).toEqual([
    { status: "queued" },
    { status: "cancelled", reason: "removed_from_queue", requestedBy: owner.userId, stoppedBy: owner.userId },
  ]);

  const restored = await restoreRoom(deps, owner, { roomId, eventId: randomUUID() });

  expect(restored.ok).toBe(true);
  expect([await statusOf(deps, owner, request.runId), await statusOf(deps, owner, queuedId)]).toEqual([
    "cancelled",
    "cancelled",
  ]);
  expect(approvalTrail(await eventsOf(deps, owner, roomId))).toEqual(["approval.requested", "approval.cancelled"]);
});

// fails if: archiving while the model writes lets what it wrote reach the archived Room, or the run does not end
// stopped by who archived (the orchestrator's decision on #440: as "Stop" does)
it("archiving during the generation posts nothing of what the model wrote, and the run ends stopped by who archived", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await launchRoom(deps);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  const request = requestOf(owner, run, roomId);
  const runtime = new FakeAgentRuntime().willWriteUntilAborted(CANARY);
  const worker = await runWorkerFor(env, runtime, { deps });

  const end = await worker.runUntil(async () => {
    await launcher.launch(request);
    await untilStarted(env, request.runId);
    await runtime.partialWritten();
    const archived = await archive(deps, owner, roomId);
    expect(archived.type === "room.archived" && archived.payload).toEqual({ cancelled: { runs: 1, approvals: 0 } });
    return ended(request);
  });

  expect(end).toEqual({ outcome: "stopped" });
  const events = await eventsOf(deps, owner, roomId);
  expect(agentReplies(events)).toEqual([]);
  expect(statesOf(events, request.runId).at(-1)).toEqual({
    status: "cancelled",
    reason: "stopped",
    requestedBy: owner.userId,
    stoppedBy: owner.userId,
    actions: [],
  });
  expect(JSON.stringify(deps.logger.lines)).not.toContain(CANARY);
});

// fails if: an approval decided in the same instant as the archive both runs its operation and is cancelled, or
// neither: one of the two comes first under the Room's lock, and the other follows from it (#440)
it("an approval decided in the same instant as the archive ends one way only", async () => {
  const { deps, linear, owner, roomId, request } = await roomWithLinear();
  const runtime = new FakeAgentRuntime().willAskApproval("linear_acme__create_issue", ISSUE);
  const worker = await runWorkerFor(env, runtime, { deps });

  const decided = await worker.runUntil(async () => {
    await launcher.launch(request);
    const asked = await requested(deps, owner, roomId);
    const [decision] = await Promise.all([
      decideApproval({ ...deps, runLauncher: launcher }, owner, {
        roomId,
        approvalId: asked.payload.approvalId,
        eventId: randomUUID(),
        decision: "approve",
      }),
      archive(deps, owner, roomId),
    ]);
    await ended(request);
    return decision;
  });

  const trail = approvalTrail(await eventsOf(deps, owner, roomId));
  if (decided.ok) {
    // Approved first: the run was stopped after, and its action ran before the stop or never began.
    expect(trail.slice(0, 2)).toEqual(["approval.requested", "approval.approved"]);
    expect(trail).not.toContain("approval.cancelled");
    expect(linear.calls.length).toBe(trail.includes("action.finished executed") ? 1 : 0);
  } else {
    // Archived first: the decision was refused, the request cancelled, and nothing reached the Tool.
    expect(decided.error.code).toBe("room_archived");
    expect(trail).toEqual(["approval.requested", "approval.cancelled"]);
    expect(linear.calls).toEqual([]);
  }
});
