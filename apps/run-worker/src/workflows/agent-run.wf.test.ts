import { agentQueueWorkflowId, RUN_WORKFLOW, type RunRequest, runWorkflowId } from "@agora/contracts";
import {
  type AuthContext,
  createTemporalRunLauncher,
  listRoomEvents,
  postMessageAndRequestRuns,
  queueRuns,
  removeRoomAgent,
} from "@agora/domain";
import { FakeAgentRuntime, makeTestDeps, mentionOf, roomWithAgent } from "@agora/domain/testing";
import { WorkflowFailedError } from "@temporalio/client";
import { CancelledFailure, defaultPayloadConverter } from "@temporalio/common";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { afterAll, beforeAll, expect, it } from "vitest";
import { runWorkerFor, startTemporal } from "../testing/temporal.ts";

// #18: a run's durable execution, against Temporal's development server with a faked agent runtime.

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

/** Ada's Room with Atlas and a run queued for her request, ready to launch. */
async function queuedRun(deps: TestDeps): Promise<{ request: RunRequest; owner: AuthContext; roomId: string }> {
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  return {
    owner,
    roomId,
    request: {
      runId: run.runId,
      roomId,
      agentId,
      workspaceId: owner.workspaceId,
      requestedBy: owner.userId,
      role: owner.role,
    },
  };
}

/** The agent's queue: it ends once it started the runs it was given. */
const queueOf = (request: RunRequest) =>
  env.client.workflow.getHandle(agentQueueWorkflowId(request.roomId, request.agentId));

/** The texts of the agents' messages in the Room, in the log's order: each reply of a run (#19). */
async function agentReplies(deps: TestDeps, owner: AuthContext, roomId: string): Promise<string[]> {
  const log = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  if (!log.ok) throw new Error(log.error.code);
  return log.value.events.flatMap((event) =>
    event.type === "message.posted" && event.author.type === "agent" ? [event.payload.text] : [],
  );
}

/** The statuses of the run.state_changed events of the Room, in the log's order. */
async function runStatuses(deps: TestDeps, owner: AuthContext, roomId: string): Promise<string[]> {
  const log = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  if (!log.ok) throw new Error(log.error.code);
  return log.value.events.flatMap((event) => (event.type === "run.state_changed" ? [event.payload.status] : []));
}

// fails if: a person's mention of an agent of the Room does not become a queued run and a workflow whose id is the
// run's (the first test of #18)
it("a mention of an agent of the Room creates a queued run and a workflow with the same id", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada, "we ship on Friday");
  const runtime = new FakeAgentRuntime().willReply("Friday.");
  const worker = await runWorkerFor(env, runtime, { deps });

  // The API's path: the message, then its runs launched on Temporal.
  const posted = await postMessageAndRequestRuns({ ...deps, runLauncher: launcher }, owner, {
    roomId,
    eventId: crypto.randomUUID(),
    text: "@Atlas when do we ship?",
    ...mentionOf("@Atlas when do we ship?", agentId),
  });

  expect(posted.ok).toBe(true);
  const log = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  const queued = log.ok ? log.value.events.filter((event) => event.type === "run.state_changed") : [];
  expect(queued.map((event) => event.type === "run.state_changed" && event.payload.status)).toEqual(["queued"]);
  const runId = queued[0]?.type === "run.state_changed" ? queued[0].payload.runId : "";
  const reply = await worker.runUntil(async () => {
    await env.client.workflow.getHandle(agentQueueWorkflowId(roomId, agentId)).result();
    return env.client.workflow.getHandle(`run_${runId}`).result();
  });
  expect(reply).toEqual({ outcome: "posted" });
  expect(await agentReplies(deps, owner, roomId)).toEqual(["Friday."]);
  expect(await runStatuses(deps, owner, roomId)).toEqual(["queued", "working", "done"]);
});

// fails if: the launched run has no workflow with its id, its states are not queued, working, done in this order, the
// reply the model's activity built is not plain, or the reply posted is not the model's, whole
it("a launched run runs as the workflow with the run's id, goes queued, working, done, and posts the reply whole", async () => {
  const deps = makeTestDeps();
  const { request, owner, roomId } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime().willReply("Olá, Ágora — ação, 日本語, 🙂.", {
    inputTokens: 29,
    outputTokens: 15,
    totalTokens: 44,
    costUsd: 0.000010700000000000001,
  });
  const worker = await runWorkerFor(env, runtime, { deps });

  const reply = await worker.runUntil(async () => {
    await launcher.launch(request);
    await queueOf(request).result();
    return env.client.workflow.getHandle(runWorkflowId(request.runId)).result();
  });

  expect(runWorkflowId(request.runId)).toBe(`run_${request.runId}`);
  expect(reply).toStrictEqual({ outcome: "posted" });
  expect(await agentReplies(deps, owner, roomId)).toEqual(["Olá, Ágora — ação, 日本語, 🙂."]);
  const history = await env.client.workflow.getHandle(runWorkflowId(request.runId)).fetchHistory();
  const results = (history.events ?? []).flatMap((event) =>
    (event.activityTaskCompletedEventAttributes?.result?.payloads ?? []).map((payload) =>
      defaultPayloadConverter.fromPayload(payload),
    ),
  );
  // What crosses Temporal's serialization from the model's turn (#18, item 12): small and plain.
  expect(results).toContainEqual({
    kind: "reply",
    text: "Olá, Ágora — ação, 日本語, 🙂.",
    usage: {
      inputTokens: 29,
      outputTokens: 15,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 44,
      costUsd: 0.000010700000000000001,
    },
  });
  expect(runtime.calls).toHaveLength(1);
  expect(await runStatuses(deps, owner, roomId)).toEqual(["queued", "working", "done"]);
  const description = await env.client.workflow.getHandle(runWorkflowId(request.runId)).describe();
  expect(description.type).toBe(RUN_WORKFLOW);
});

// fails if: a second launch of the same run, or a second start of its workflow, runs the agent again once the first
// one finished (Temporal's default reuse policy), or is not taken as a success
it("launching a run again after it finished runs nothing again, and is a success", async () => {
  const deps = makeTestDeps();
  const { request, owner, roomId } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime().willReply("once");
  const worker = await runWorkerFor(env, runtime, { deps });

  await worker.runUntil(async () => {
    await launcher.launch(request);
    await queueOf(request).result();
    await env.client.workflow.getHandle(runWorkflowId(request.runId)).result();
    await launcher.launch(request);
    await launcher.launch(request);
    await queueOf(request).result();
  });

  expect(runtime.calls).toHaveLength(1);
  expect(await runStatuses(deps, owner, roomId)).toEqual(["queued", "working", "done"]);
  const executions = [];
  for await (const execution of env.client.workflow.list({ query: `WorkflowId = "${runWorkflowId(request.runId)}"` })) {
    executions.push(execution.runId);
  }
  expect(executions).toHaveLength(1);
});

/** Launches the run and waits for its queue to have started it; the run's workflow handle. */
async function launched(request: RunRequest) {
  await launcher.launch(request);
  await queueOf(request).result();
  return env.client.workflow.getHandle(runWorkflowId(request.runId));
}

// fails if: cancelling the run's workflow does not reach the call to the model, or takes longer than about one
// heartbeat interval (2 seconds with the starting values)
it("cancelling the workflow of a run in progress stops the call to the model within about 2 seconds", async () => {
  const deps = makeTestDeps();
  const { request } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime().willGenerateUntilAborted();
  const worker = await runWorkerFor(env, runtime, { deps });

  const outcome = await worker.runUntil(async () => {
    const handle = await launched(request);
    await runtime.callStarted(1);
    // After the first heartbeat reached the server: the SDK holds the next ones back for the throttle interval, and
    // the cancellation reaches the activity only in the answer to one of them.
    await expect
      .poll(async () => (await handle.describe()).raw.pendingActivities?.[0]?.lastHeartbeatTime ?? null, {
        timeout: 10_000,
      })
      .not.toBeNull();
    const cancelledAt = performance.now();
    await handle.cancel();
    const result = await handle.result().catch((error: unknown) => error);
    return { result, stoppedAfterMs: (runtime.abortedAt[0] ?? Number.POSITIVE_INFINITY) - cancelledAt };
  });

  expect(outcome.result).toBeInstanceOf(WorkflowFailedError);
  expect(outcome.result).toMatchObject({ cause: expect.any(CancelledFailure) });
  // Up to one heartbeat interval (2 s), plus the round trip to the server; Temporal's default throttle gives some 24 s.
  expect(outcome.stoppedAfterMs).toBeLessThan(3_000);
  expect(runtime.calls).toHaveLength(1);
});

// fails if: a refusal of the provider (401) is retried, paying for nothing
it("a 401 from the provider is not retried, and the run fails", async () => {
  const deps = makeTestDeps();
  const { request } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime().willFail(401, false).willReply("never");
  const worker = await runWorkerFor(env, runtime, { deps });

  const result = await worker.runUntil(async () => (await launched(request)).result().catch((error: unknown) => error));

  expect(result).toBeInstanceOf(WorkflowFailedError);
  expect(runtime.calls).toHaveLength(1);
});

// fails if: a failure for now (5xx) is not retried, or is retried past the maximum of attempts
it("a 5xx from the provider is retried up to the maximum of attempts, then the run fails", async () => {
  const deps = makeTestDeps();
  const { request } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime().willFail(500, true).willFail(503, true).willFail(500, true).willReply("late");
  const worker = await runWorkerFor(env, runtime, { deps });

  const result = await worker.runUntil(async () => (await launched(request)).result().catch((error: unknown) => error));

  expect(result).toBeInstanceOf(WorkflowFailedError);
  expect(runtime.calls).toHaveLength(3);
});

// fails if: a 5xx that passes on the next attempt is not retried
it("a 5xx followed by a reply ends the run with the reply", async () => {
  const deps = makeTestDeps();
  const { request, owner, roomId } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime().willFail(502, true).willReply("second time");
  const worker = await runWorkerFor(env, runtime, { deps });

  const reply = await worker.runUntil(async () => (await launched(request)).result());

  expect(reply).toEqual({ outcome: "posted" });
  expect(await agentReplies(deps, owner, roomId)).toEqual(["second time"]);
  expect(runtime.calls).toHaveLength(2);
  expect(await runStatuses(deps, owner, roomId)).toEqual(["queued", "working", "done"]);
});

// fails if: the run depends on the process that launched it (the API) staying up while the model generates
it("with the launcher's connection gone during the generation, as when the API restarts, the run ends normally", async () => {
  const deps = makeTestDeps();
  const { request, owner, roomId } = await queuedRun(deps);
  const generation = Promise.withResolvers<void>();
  const runtime = new FakeAgentRuntime().willReplyAfter(generation.promise, "done anyway");
  const worker = await runWorkerFor(env, runtime, { deps });

  const reply = await worker.runUntil(async () => {
    const api = createTemporalRunLauncher({ address: env.address, namespace: env.namespace ?? "default" });
    await api.launch(request);
    await runtime.callStarted(1);
    await api.close();
    generation.resolve();
    return env.client.workflow.getHandle(runWorkflowId(request.runId)).result();
  });

  expect(reply).toEqual({ outcome: "posted" });
  expect(await agentReplies(deps, owner, roomId)).toEqual(["done anyway"]);
  expect(await runStatuses(deps, owner, roomId)).toEqual(["queued", "working", "done"]);
});

// fails if: the model's activity does not heartbeat by the clock while the model is silent, so a generation longer
// than the heartbeat timeout is taken for a dead worker and paid again
it("a generation longer than the heartbeat timeout stays alive by the clock and ends on its first attempt", async () => {
  const deps = makeTestDeps();
  const { request } = await queuedRun(deps);
  const generation = Promise.withResolvers<void>();
  const runtime = new FakeAgentRuntime().willReplyAfter(generation.promise, "long answer");
  const worker = await runWorkerFor(env, runtime, {
    deps,
    settings: { heartbeatTimeoutMs: 3_000, heartbeatIntervalMs: 1_000 },
  });

  const reply = await worker.runUntil(async () => {
    const handle = await launched(request);
    await runtime.callStarted(1);
    // The model stays silent until the server has heard from the attempt for longer than the heartbeat timeout.
    await expect
      .poll(
        async () => {
          const [activity] = (await handle.describe()).raw.pendingActivities ?? [];
          const started = Number(activity?.lastStartedTime?.seconds ?? 0);
          const heard = Number(activity?.lastHeartbeatTime?.seconds ?? 0);
          return activity?.attempt === 1 && heard - started >= 4;
        },
        { timeout: 15_000, interval: 250 },
      )
      .toBe(true);
    generation.resolve();
    return handle.result();
  });

  expect(reply).toEqual({ outcome: "posted" });
  expect(runtime.calls).toHaveLength(1);
});

// fails if: an agent taken out of the Room while the model generates still posts there (orchestrator's decision on
// #19: the access is checked again before the post)
it("an agent taken out of the Room during the generation posts nothing, and its run ends", async () => {
  const deps = makeTestDeps();
  const { request, owner, roomId } = await queuedRun(deps);
  const generation = Promise.withResolvers<void>();
  const runtime = new FakeAgentRuntime().willReplyAfter(generation.promise, "for nobody");
  const worker = await runWorkerFor(env, runtime, { deps });

  const end = await worker.runUntil(async () => {
    const handle = await launched(request);
    await runtime.callStarted(1);
    const removed = await removeRoomAgent(deps, owner, {
      roomId,
      eventId: crypto.randomUUID(),
      agentId: request.agentId,
    });
    if (!removed.ok) throw new Error(removed.error.code);
    generation.resolve();
    return handle.result();
  });

  expect(end).toEqual({ outcome: "agent_not_in_room" });
  expect(await agentReplies(deps, owner, roomId)).toEqual([]);
  expect(await runStatuses(deps, owner, roomId)).toEqual(["queued", "working", "done"]);
});

// fails if: the model is called, and paid, for an agent that left the Room before its run started
it("an agent taken out of the Room before its run starts is never called, and the run ends", async () => {
  const deps = makeTestDeps();
  const { request, owner, roomId } = await queuedRun(deps);
  const removed = await removeRoomAgent(deps, owner, {
    roomId,
    eventId: crypto.randomUUID(),
    agentId: request.agentId,
  });
  if (!removed.ok) throw new Error(removed.error.code);
  const runtime = new FakeAgentRuntime();
  const worker = await runWorkerFor(env, runtime, { deps });

  const end = await worker.runUntil(async () => (await launched(request)).result());

  expect(end).toEqual({ outcome: "agent_not_in_room" });
  expect(runtime.calls).toEqual([]);
  expect(await runStatuses(deps, owner, roomId)).toEqual(["queued", "working", "done"]);
});
