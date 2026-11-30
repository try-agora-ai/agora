import { randomUUID } from "node:crypto";
import {
  RUN_RESUME_SIGNAL,
  RUN_TASK_QUEUE,
  type RunRequest,
  roomScheduleWorkflowId,
  runWorkflowId,
  toPublicId,
} from "@agora/contracts";
import {
  type AgentRuntime,
  type AuthContext,
  createTemporalRunLauncher,
  decideApproval,
  getWorkspaceRun,
  listRoomEvents,
  postMessage,
  queueRuns,
  type RoomEvent,
  readRoomLiveState,
  stopRun,
} from "@agora/domain";
import {
  collectionInRoom,
  FakeAgentRuntime,
  type FakeLinearMcpServer,
  giveAtlasTools,
  linearTool,
  makeTestDeps,
  memberOfRoom,
  mentionOf,
  roomWithAgent,
  roomWithAgents,
  startFakeLinearMcpServer,
  toolServerFor,
} from "@agora/domain/testing";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { createActivities, createApprovalActivities } from "../activities/index.ts";
import { defaultSettings, runWorkerFor, startTemporal, untilStarted } from "../testing/temporal.ts";
import { workflowsPath } from "../worker.ts";

// #387, step 6 of the demonstration of epic #4: an active member of the Room stops a run working, waiting for another
// run or for an approval, or removes one from the queue; nothing of its reply is posted, and an action under way ends
// first. Against Temporal's development server, a faked model and the fake Linear.

type TestDeps = ReturnType<typeof makeTestDeps>;
type AgentRuntimeInput = Parameters<AgentRuntime["reply"]>[0];
type AgentReply = Awaited<ReturnType<AgentRuntime["reply"]>>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const TOKEN = "lin_api_dedicated-account";
const ISSUE = { title: "Checkout fails on Safari", team: "ENG" };
// What the model writes before it is stopped: it must reach neither the Room nor a log.
const CANARY = "canary-387-partial-reply";
const ZERO = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0, costUsd: 0 };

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

/** Ada's Room with Atlas, Bea an active member of it, and a run queued for Ada's request. */
async function queuedRun(deps: TestDeps) {
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada, "@Atlas when do we ship?");
  const member = await memberOfRoom(deps, owner, roomId, bea);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  return { owner, member, request: requestOf(owner, run, roomId) };
}

/** As `queuedRun`, with Atlas given the Linear Tool, `create_issue` left "Needs approval". */
async function queuedRunWithLinear() {
  linear = await startFakeLinearMcpServer(TOKEN);
  const server = linear;
  const deps = makeTestDeps({ toolServer: toolServerFor(server) });
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada, "@Atlas file the Safari bug");
  // Linked before Bea is in the Room, so her lack of access to it is not the question here.
  const { collectionId } = await collectionInRoom(deps, owner, roomId, {
    name: "Engineering",
    source: { name: "Engineering wiki", kind: "notion" },
    documents: [],
  });
  const toolId = await linearTool(deps, owner, server, { token: TOKEN, audienceCollectionId: collectionId });
  await giveAtlasTools(deps, owner, agentId, [toolId]);
  const member = await memberOfRoom(deps, owner, roomId, bea);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  return { deps, linear: server, owner, member, request: requestOf(owner, run, roomId) };
}

/** `who` stops the run as the route does, through the real Temporal, for the signal to reach it. */
async function stop(deps: TestDeps, who: AuthContext, request: RunRequest) {
  const stopped = await stopRun({ ...deps, runLauncher: launcher }, who, {
    roomId: request.roomId,
    runId: request.runId,
    eventId: randomUUID(),
  });
  if (!stopped.ok) throw new Error(stopped.error.code);
  return stopped.value;
}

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

const runResult = (request: RunRequest) => env.client.workflow.getHandle(runWorkflowId(request.runId)).result();

/** Waits for the run to be recorded cancelled: a run that does not hear the stop never gets there. */
async function untilCancelled(deps: TestDeps, auth: AuthContext, request: RunRequest) {
  await expect
    .poll(
      async () => {
        const run = await getWorkspaceRun(deps, auth, { runId: request.runId });
        return run.ok && run.value.run.status;
      },
      { timeout: 20_000, interval: 200 },
    )
    .toBe("cancelled");
}

const ended = async (request: RunRequest) => {
  await env.client.workflow.getHandle(roomScheduleWorkflowId(request.roomId)).result();
  return runResult(request);
};

/** Waits for the first heartbeat of the model's turn to reach the server: a cancellation reaches it only then. */
async function heartbeatReached(request: RunRequest) {
  const handle = env.client.workflow.getHandle(runWorkflowId(request.runId));
  await expect
    .poll(async () => (await handle.describe()).raw.pendingActivities?.[0]?.lastHeartbeatTime ?? null, {
      timeout: 10_000,
    })
    .not.toBeNull();
}

// fails if: the text the model wrote before the stop is posted, as a cancellation by Temporal posts it (ADR-0037), or
// reaches a log, or the run does not end cancelled with `stopped` and who stopped it (P10, the first test of #387)
it("stopping during the generation posts nothing of what the model wrote, and the run ends stopped by who stopped it", async () => {
  const deps = makeTestDeps();
  const { owner, member, request } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime().willWriteUntilAborted(CANARY);
  const worker = await runWorkerFor(env, runtime, { deps });

  const end = await worker.runUntil(async () => {
    await launcher.launch(request);
    await untilStarted(env, request.runId);
    await runtime.partialWritten();
    await heartbeatReached(request);
    expect(await stop(deps, member, request)).toEqual({ outcome: "stopped", stoppedFrom: "working" });
    await untilCancelled(deps, owner, request);
    return ended(request);
  });

  expect(end).toEqual({ outcome: "stopped" });
  const events = await eventsOf(deps, owner, request.roomId);
  expect(agentReplies(events)).toEqual([]);
  expect(statesOf(events, request.runId)).toEqual([
    { status: "queued" },
    { status: "working" },
    { status: "cancelled", reason: "stopped", requestedBy: owner.userId, stoppedBy: member.userId, actions: [] },
  ]);
  expect(JSON.stringify(deps.logger.lines)).not.toContain(CANARY);
  expect(deps.logger.lines).toContainEqual(
    expect.objectContaining({
      msg: "run stopped",
      runId: toPublicId("run", request.runId),
      userId: toPublicId("user", member.userId),
      stoppedFrom: "working",
    }),
  );
});

// fails if: a run stopped while it waits for a decision keeps waiting, leaves its request pending, or a decision
// after the stop is taken or runs the operation (P10)
it("stopping a run that waits for a decision cancels the request, the run ends, and approving after is refused", async () => {
  const { deps, linear, owner, member, request } = await queuedRunWithLinear();
  const runtime = new FakeAgentRuntime().willAskApproval("linear_acme__create_issue", ISSUE);
  const worker = await runWorkerFor(env, runtime, { deps });

  const end = await worker.runUntil(async () => {
    await launcher.launch(request);
    await requested(deps, owner, request.roomId);
    expect(await stop(deps, member, request)).toEqual({ outcome: "stopped", stoppedFrom: "awaiting_approval" });
    return ended(request);
  });

  expect(end).toEqual({ outcome: "stopped" });
  const asked = await requested(deps, owner, request.roomId);
  const late = await decideApproval({ ...deps, runLauncher: launcher }, owner, {
    roomId: request.roomId,
    approvalId: asked.payload.approvalId,
    eventId: randomUUID(),
    decision: "approve",
  });
  expect(late.ok ? "ok" : late.error.code).toBe("approval_not_pending");
  expect(linear.calls).toEqual([]);
  const events = await eventsOf(deps, owner, request.roomId);
  expect(approvalTrail(events)).toEqual(["approval.requested", "approval.cancelled"]);
  expect(agentReplies(events)).toEqual([]);
  expect(statesOf(events, request.runId).at(-1)).toEqual({
    status: "cancelled",
    reason: "stopped",
    requestedBy: owner.userId,
    stoppedBy: member.userId,
    actions: [],
  });
});

// fails if: a stop during the approved write interrupts it, leaving the record inexact, the stopped run goes on
// generating, or its event does not list the action it executed (P10: "an action under way ends before the stop")
it("stopping during the approved action lets it end executed, lists it, and the reply never goes on", async () => {
  const { deps, linear, owner, member, request } = await queuedRunWithLinear();
  // The resumed reply is scripted: the run never asks for it once stopped.
  const runtime = new FakeAgentRuntime()
    .willAskApproval("linear_acme__create_issue", ISSUE)
    .willResume(() => `${CANARY} Filed it.`);
  const worker = await runWorkerFor(env, runtime, { deps });

  const end = await worker.runUntil(async () => {
    await launcher.launch(request);
    const asked = await requested(deps, owner, request.roomId);
    // Every answer of the server waits: the execution is under way when the stop comes.
    linear.delayAnswers(1_500);
    const before = linear.requests.length;
    const decided = await decideApproval({ ...deps, runLauncher: launcher }, member, {
      roomId: request.roomId,
      approvalId: asked.payload.approvalId,
      eventId: randomUUID(),
      decision: "approve",
    });
    expect(decided.ok).toBe(true);
    await expect.poll(() => linear.requests.length, { timeout: 20_000 }).toBeGreaterThan(before);
    expect(linear.calls).toEqual([]);
    expect((await stop(deps, owner, request)).outcome).toBe("stopped");
    return ended(request);
  });

  expect(end).toEqual({ outcome: "stopped" });
  expect(linear.calls).toEqual([{ operation: "create_issue", args: ISSUE }]);
  expect(runtime.resumedWith).toEqual([]);
  const events = await eventsOf(deps, owner, request.roomId);
  expect(approvalTrail(events)).toEqual(["approval.requested", "approval.approved", "action.finished executed"]);
  expect(agentReplies(events)).toEqual([]);
  const asked = await requested(deps, owner, request.roomId);
  expect(statesOf(events, request.runId).at(-1)).toEqual({
    status: "cancelled",
    reason: "stopped",
    requestedBy: owner.userId,
    stoppedBy: owner.userId,
    actions: [{ approvalId: asked.payload.approvalId, toolName: "Linear", operation: "create_issue" }],
  });
});

// fails if: a run stopped after its approval, while it waits for its place back in the Room's schedule, still runs the
// approved action once it gets the place (P10: the stop comes before the action begins)
it("stopping an approved run that waits for its place back runs no action, and the action is never begun", async () => {
  const { deps, linear, owner, member, request } = await queuedRunWithLinear();
  const otherDone = Promise.withResolvers<void>();
  const runtime = new FakeAgentRuntime()
    .willAskApproval("linear_acme__create_issue", ISSUE)
    .willReplyAfter(otherDone.promise, "Friday.");
  const worker = await runWorkerFor(env, runtime, { deps });

  const end = await worker.runUntil(async () => {
    await launcher.launch(request);
    const asked = await requested(deps, owner, request.roomId);
    // Another request to Atlas takes its place while the run waits for the decision.
    const text = "@Atlas when do we ship?";
    const posted = await postMessage(deps, owner, {
      roomId: request.roomId,
      eventId: randomUUID(),
      text,
      ...mentionOf(text, request.agentId),
    });
    if (!posted.ok) throw new Error(posted.error.code);
    const [run] = await queueRuns(deps, owner, {
      roomId: request.roomId,
      triggerSeq: posted.value.event.seq,
      agentIds: [request.agentId],
    });
    if (!run) throw new Error("no run was queued");
    const other = requestOf(owner, run, request.roomId);
    await launcher.launch(other);
    await untilStarted(env, other.runId);
    const decided = await decideApproval({ ...deps, runLauncher: launcher }, member, {
      roomId: request.roomId,
      approvalId: asked.payload.approvalId,
      eventId: randomUUID(),
      decision: "approve",
    });
    expect(decided.ok).toBe(true);
    // The run asked its schedule for its place back, which Atlas's other run holds.
    const schedule = env.client.workflow.getHandle(roomScheduleWorkflowId(request.roomId));
    await expect
      .poll(
        async () =>
          ((await schedule.fetchHistory()).events ?? []).some(
            (event) => event.workflowExecutionSignaledEventAttributes?.signalName === RUN_RESUME_SIGNAL,
          ),
        { timeout: 20_000, interval: 200 },
      )
      .toBe(true);
    expect((await stop(deps, member, request)).outcome).toBe("stopped");
    await untilCancelled(deps, owner, request);
    otherDone.resolve();
    return ended(request);
  });

  expect(end).toEqual({ outcome: "stopped" });
  expect(linear.calls).toEqual([]);
  const events = await eventsOf(deps, owner, request.roomId);
  expect(approvalTrail(events)).toEqual(["approval.requested", "approval.approved", "action.finished interrupted"]);
  expect(statesOf(events, request.runId).at(-1)).toMatchObject({ reason: "stopped", actions: [] });
  expect(agentReplies(events)).toEqual(["Friday."]);
});

// fails if: a run removed from the queue works when its turn comes, or holds its agent so the next request in the
// queue never starts (P10)
it("removing a queued run: it never works, and the next request to the same agent starts after the one working", async () => {
  const deps = makeTestDeps();
  const { owner, member, request: first } = await queuedRun(deps);
  const more = async (text: string) => {
    const posted = await postMessage(deps, owner, {
      roomId: first.roomId,
      eventId: randomUUID(),
      text,
      ...mentionOf(text, first.agentId),
    });
    if (!posted.ok) throw new Error(posted.error.code);
    const [run] = await queueRuns(deps, owner, {
      roomId: first.roomId,
      triggerSeq: posted.value.event.seq,
      agentIds: [first.agentId],
    });
    if (!run) throw new Error("no run was queued");
    return requestOf(owner, run, first.roomId);
  };
  const removed = await more("@Atlas and the release notes?");
  const next = await more("@Atlas and the changelog?");
  const firstDone = Promise.withResolvers<void>();
  const runtime = new FakeAgentRuntime().willReplyAfter(firstDone.promise, "Friday.").willReply("Monday.");
  const worker = await runWorkerFor(env, runtime, { deps });

  const results = await worker.runUntil(async () => {
    for (const request of [first, removed, next]) await launcher.launch(request);
    await untilStarted(env, first.runId);
    expect(await stop(deps, member, removed)).toEqual({ outcome: "removed_from_queue", stoppedFrom: "queued" });
    firstDone.resolve();
    await ended(next);
    return Promise.all([first, removed, next].map(runResult));
  });

  expect(results).toEqual([{ outcome: "posted" }, { outcome: "removed_from_queue" }, { outcome: "posted" }]);
  const events = await eventsOf(deps, owner, first.roomId);
  expect(agentReplies(events)).toEqual(["Friday.", "Monday."]);
  expect(statesOf(events, removed.runId)).toEqual([
    { status: "queued" },
    { status: "cancelled", reason: "removed_from_queue", requestedBy: owner.userId, stoppedBy: member.userId },
  ]);
  expect(runtime.calls).toHaveLength(2);
  const record = await getWorkspaceRun(deps, owner, { runId: removed.runId });
  expect(record.ok && record.value.run.status).toBe("cancelled");
});

/** The Redator's model: it waits for `runId` with `wait_for_run`, then writes, whatever the wait read. */
function redatorWaitingFor(runId: string): AgentRuntime {
  return {
    readsImages: () => false,
    contextWindow: () => undefined,
    async reply(input: AgentRuntimeInput): Promise<AgentReply> {
      const wait = input.tools?.find((tool) => tool.name === "wait_for_run");
      if (!wait) throw new Error("the Redator was not offered wait_for_run");
      input.afterModelCall(ZERO);
      await wait.execute({ run: toPublicId("run", runId) }, input.signal).catch(() => undefined);
      input.mayCallModelAgain();
      input.afterModelCall(ZERO);
      return { kind: "finished", text: `${CANARY} Summary for the board.`, usage: ZERO };
    },
  };
}

// fails if: a run stopped while it waits for another run keeps waiting, or posts the reply its model finished as the
// stop came (P10, E7)
it("stopping a run that waits for another run ends it with nothing posted, and the other run goes on", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentIds, requestSeq } = await roomWithAgents(deps, ada, ["Analista", "Redator"]);
  const [analista, redator] = (await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds })).map((run) =>
    requestOf(owner, run, roomId),
  );
  if (!analista || !redator) throw new Error("the runs were not queued");
  const numbers = Promise.withResolvers<void>();
  const analistaModel = new FakeAgentRuntime().willReplyAfter(numbers.promise, "Revenue 12 million.");
  const runtime: AgentRuntime = {
    readsImages: () => false,
    contextWindow: () => undefined,
    reply: (input) =>
      input.systemPrompt.includes("You are Redator.")
        ? redatorWaitingFor(analista.runId).reply(input)
        : analistaModel.reply(input),
  };
  const worker = await runWorkerFor(env, runtime, { deps });

  const results = await worker.runUntil(async () => {
    for (const request of [analista, redator]) await launcher.launch(request);
    await expect
      .poll(async () => (await readRoomLiveState(deps, roomId)).typing, { timeout: 30_000 })
      .toContainEqual({
        type: "agent",
        id: redator.agentId,
        step: { kind: "waiting_for_run", agentId: analista.agentId, startedAtMs: expect.any(Number) },
      });
    expect((await stop(deps, owner, redator)).outcome).toBe("stopped");
    const stopped = await runResult(redator);
    numbers.resolve();
    return [stopped, await ended(analista)];
  });

  expect(results).toEqual([{ outcome: "stopped" }, { outcome: "posted" }]);
  expect(agentReplies(await eventsOf(deps, owner, roomId))).toEqual(["Revenue 12 million."]);
});

// fails if: a stop accepted while resumeAfterDecision returns still lets the approved action start in nonCancellable
it.each(["resumeAfterDecision", "executeAction"] as const)(
  "a stop during %s prevents the approved action from starting",
  async (held) => {
    const { deps, linear, owner, member, request } = await queuedRunWithLinear();
    const runtime = new FakeAgentRuntime()
      .willAskApproval("linear_acme__create_issue", ISSUE)
      .willResume(() => "Filed.");
    const activities = createApprovalActivities({ ...deps, agentRuntime: runtime }, defaultSettings());
    const reached = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const worker = await Worker.create({
      connection: env.nativeConnection,
      taskQueue: RUN_TASK_QUEUE,
      workflowsPath,
      activities: {
        ...createActivities({ ...deps, agentRuntime: runtime }, defaultSettings()),
        ...activities,
        async resumeAfterDecision(...args: Parameters<typeof activities.resumeAfterDecision>) {
          const decision = await activities.resumeAfterDecision(...args);
          if (held === "resumeAfterDecision") {
            reached.resolve();
            await release.promise;
          }
          return decision;
        },
        async executeAction(...args: Parameters<typeof activities.executeAction>) {
          if (held === "executeAction") {
            reached.resolve();
            await release.promise;
          }
          return activities.executeAction(...args);
        },
      },
    });
    const end = await worker.runUntil(async () => {
      await launcher.launch(request);
      const asked = await requested(deps, owner, request.roomId);
      const decided = await decideApproval({ ...deps, runLauncher: launcher }, member, {
        roomId: request.roomId,
        approvalId: asked.payload.approvalId,
        eventId: randomUUID(),
        decision: "approve",
      });
      expect(decided.ok).toBe(true);
      await reached.promise;
      try {
        expect((await stop(deps, member, request)).outcome).toBe("stopped");
      } finally {
        release.resolve();
      }
      return ended(request);
    });
    expect(linear.calls).toEqual([]);
    expect(end).toEqual({ outcome: "stopped" });
    const events = await eventsOf(deps, owner, request.roomId);
    expect(approvalTrail(events)).toEqual(["approval.requested", "approval.approved", "action.finished interrupted"]);
    expect(statesOf(events, request.runId).at(-1)).toMatchObject({
      reason: "stopped",
      stoppedBy: member.userId,
      actions: [],
    });
    expect(agentReplies(events)).toEqual([]);
    expect(runtime.resumedWith).toEqual([]);
  },
);

// fails if: endRun writes model_refused after the database has already accepted the stop
it("a stop accepted before endRun writes wins over the model refusal", async () => {
  const deps = makeTestDeps();
  const { owner, member, request } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime().willFail(401, false);
  const activities = createActivities({ ...deps, agentRuntime: runtime }, defaultSettings());
  const reached = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const worker = await Worker.create({
    connection: env.nativeConnection,
    taskQueue: RUN_TASK_QUEUE,
    workflowsPath,
    activities: {
      ...activities,
      ...createApprovalActivities({ ...deps, agentRuntime: runtime }, defaultSettings()),
      async endRun(...args: Parameters<typeof activities.endRun>) {
        reached.resolve();
        await release.promise;
        return activities.endRun(...args);
      },
    },
  });
  const end = await worker.runUntil(async () => {
    await launcher.launch(request);
    await reached.promise;
    try {
      expect((await stop(deps, member, request)).outcome).toBe("stopped");
    } finally {
      release.resolve();
    }
    return ended(request);
  });
  expect(end).toEqual({ outcome: "stopped" });
  const events = await eventsOf(deps, owner, request.roomId);
  expect(statesOf(events, request.runId)).toEqual([
    { status: "queued" },
    { status: "working" },
    { status: "cancelled", reason: "stopped", requestedBy: owner.userId, stoppedBy: member.userId, actions: [] },
  ]);
  expect(agentReplies(events)).toEqual([]);
});
