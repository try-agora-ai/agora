import { agentQueueWorkflowId, type RunRequest, runWorkflowId } from "@agora/contracts";
import { type AuthContext, createTemporalRunLauncher, listRoomEvents, queueRuns } from "@agora/domain";
import { FakeAgentRuntime, makeTestDeps, roomWithAgent } from "@agora/domain/testing";
import { WorkflowFailedError } from "@temporalio/client";
import { CancelledFailure, defaultPayloadConverter } from "@temporalio/common";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { afterAll, beforeAll, expect, it } from "vitest";
import { runWorkerFor, startTemporal } from "../testing/temporal.ts";

// #37: every outcome of a run has a final state and what the Room shows for it, against Temporal's development
// server with a faked agent runtime that writes slowly, hangs, and reports zero usage when aborted, as the real model.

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

/** Ada's Room, in Portuguese, with Atlas and a run queued for her request. */
async function queuedRun(
  deps: TestDeps,
): Promise<{ request: RunRequest; owner: AuthContext; roomId: string; requestSeq: number }> {
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada, "@Atlas quando sai a versão nova?");
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  const request = {
    runId: run.runId,
    roomId,
    agentId,
    workspaceId: owner.workspaceId,
    requestedBy: owner.userId,
    role: owner.role,
  };
  return { request, owner, roomId, requestSeq };
}

/** Launches the run and waits for its queue to have started it; the run's workflow handle. */
async function launched(request: RunRequest) {
  await launcher.launch(request);
  await env.client.workflow.getHandle(agentQueueWorkflowId(request.roomId, request.agentId)).result();
  return env.client.workflow.getHandle(runWorkflowId(request.runId));
}

/** The agents' messages in the Room, in the log's order, with the seq of the request each answers. */
async function agentMessages(deps: TestDeps, owner: AuthContext, roomId: string) {
  const log = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  if (!log.ok) throw new Error(log.error.code);
  return log.value.events.flatMap((event) =>
    event.type === "message.posted" && event.author.type === "agent"
      ? [{ text: event.payload.text, replyToSeq: event.payload.replyToSeq }]
      : [],
  );
}

/** The payloads of the run.state_changed events of the Room, without the run's ids, in the log's order. */
async function runStates(deps: TestDeps, owner: AuthContext, roomId: string) {
  const log = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  if (!log.ok) throw new Error(log.error.code);
  return log.value.events.flatMap((event) => {
    if (event.type !== "run.state_changed") return [];
    const { runId: _run, agentId: _agent, triggerSeq: _trigger, ...state } = event.payload;
    return [state];
  });
}

/** What each completed activity of the run returned, in the history's order: what crossed Temporal's serialization. */
async function activityResults(handle: Awaited<ReturnType<typeof launched>>): Promise<unknown[]> {
  const history = await handle.fetchHistory();
  return (history.events ?? []).flatMap((event) =>
    (event.activityTaskCompletedEventAttributes?.result?.payloads ?? []).map((payload) =>
      defaultPayloadConverter.fromPayload(payload),
    ),
  );
}

/** Waits for the first heartbeat of the model's turn to reach the server: a cancellation reaches it only then. */
async function heartbeatReached(handle: Awaited<ReturnType<typeof launched>>) {
  await expect
    .poll(async () => (await handle.describe()).raw.pendingActivities?.[0]?.lastHeartbeatTime ?? null, {
      timeout: 10_000,
    })
    .not.toBeNull();
}

// fails if: the text the agent wrote before its run was cancelled is lost, posted twice or without the notice, or
// the run does not end cancelled (the first test of #37)
it("cancelling the workflow of a run with partial text posts it once, with the notice, and ends cancelled", async () => {
  const deps = makeTestDeps();
  const { request, owner, roomId, requestSeq } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime().willWriteUntilAborted("A versão nova sai na sexta, depois");
  const worker = await runWorkerFor(env, runtime, { deps });

  const result = await worker.runUntil(async () => {
    const handle = await launched(request);
    await runtime.partialWritten();
    await heartbeatReached(handle);
    await handle.cancel();
    return handle.result().catch((error: unknown) => error);
  });

  expect(result).toBeInstanceOf(WorkflowFailedError);
  expect(result).toMatchObject({ cause: expect.any(CancelledFailure) });
  expect(await agentMessages(deps, owner, roomId)).toEqual([
    { text: "A versão nova sai na sexta, depois\n\nAtlas was stopped before finishing.", replyToSeq: requestSeq },
  ]);
  expect(await runStates(deps, owner, roomId)).toEqual([
    { status: "queued" },
    { status: "working" },
    { status: "cancelled", reason: "partial_posted", requestedBy: owner.userId },
  ]);
});

// fails if: a run cancelled before its agent wrote anything posts an empty message, or does not end cancelled with
// nothing posted, the state the Room shows as a line
it("cancelling the workflow of a run before any text posts nothing and ends cancelled", async () => {
  const deps = makeTestDeps();
  const { request, owner, roomId } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime().willGenerateUntilAborted();
  const worker = await runWorkerFor(env, runtime, { deps });

  const result = await worker.runUntil(async () => {
    const handle = await launched(request);
    await runtime.callStarted(1);
    await heartbeatReached(handle);
    await handle.cancel();
    return handle.result().catch((error: unknown) => error);
  });

  expect(result).toMatchObject({ cause: expect.any(CancelledFailure) });
  expect(await agentMessages(deps, owner, roomId)).toEqual([]);
  expect(await runStates(deps, owner, roomId)).toEqual([
    { status: "queued" },
    { status: "working" },
    { status: "cancelled", reason: "nothing_posted", requestedBy: owner.userId },
  ]);
});

// fails if: a worker shutting down posts what the agent had written, or moves the run, instead of handing the
// generation to another worker (`workerShutdown` is not an outcome)
it("shutting the worker down during the generation posts no partial text, and another worker finishes the run", async () => {
  const deps = makeTestDeps();
  const { request, owner, roomId, requestSeq } = await queuedRun(deps);
  const leaving = new FakeAgentRuntime().willWriteUntilAborted("metade da resposta");
  const first = await runWorkerFor(env, leaving, { deps });
  const firstRunning = first.run();
  await launched(request);
  await leaving.partialWritten();

  first.shutdown();
  await firstRunning;
  const staying = new FakeAgentRuntime().willReply("a resposta inteira");
  const second = await runWorkerFor(env, staying, { deps });
  const end = await second.runUntil(env.client.workflow.getHandle(runWorkflowId(request.runId)).result());

  expect(leaving.abortedAt).toHaveLength(1);
  expect(end).toEqual({ outcome: "posted" });
  expect(await agentMessages(deps, owner, roomId)).toEqual([{ text: "a resposta inteira", replyToSeq: requestSeq }]);
  expect(await runStates(deps, owner, roomId)).toEqual([
    { status: "queued" },
    { status: "working" },
    { status: "done" },
  ]);
});

// fails if: the usage of a call to the model cut short is recorded as zero, as the provider reports it, rather than
// unknown, or the run's cost does not say it is incomplete
it("the usage of a call cut short is unknown, not zero, and the run's cost says it is incomplete", async () => {
  const deps = makeTestDeps();
  const { request } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime().willWriteUntilAborted("Quase lá");
  const worker = await runWorkerFor(env, runtime, { deps });

  const handle = await worker.runUntil(async () => {
    const handle = await launched(request);
    await runtime.partialWritten();
    await heartbeatReached(handle);
    await handle.cancel();
    await handle.result().catch(() => undefined);
    return handle;
  });

  expect(await activityResults(handle)).toContainEqual({
    kind: "cancelled",
    text: "Quase lá",
    usage: { known: false },
    cost: { microUsd: 0, complete: false },
  });
});

// fails if: a stream of the model that stops sending holds the attempt until the activity's timeout (10 minutes)
// instead of being aborted past the idle limit and retried, or the run's cost hides the call it lost
it("a stream that stops sending is aborted past the idle limit, and the model's turn is retried", async () => {
  const deps = makeTestDeps();
  const { request, owner, roomId, requestSeq } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime().willGenerateUntilAborted().willReply("na segunda tentativa");
  const worker = await runWorkerFor(env, runtime, {
    deps,
    settings: { streamIdleTimeoutMs: 500, modelRetryInitialMs: 100 },
  });

  const { end, handle } = await worker.runUntil(async () => {
    const handle = await launched(request);
    return { end: await handle.result(), handle };
  });

  expect(end).toEqual({ outcome: "posted" });
  expect(runtime.abortedAt).toHaveLength(1);
  expect(runtime.calls).toHaveLength(2);
  expect(await agentMessages(deps, owner, roomId)).toEqual([{ text: "na segunda tentativa", replyToSeq: requestSeq }]);
  expect(await activityResults(handle)).toContainEqual(
    expect.objectContaining({ kind: "reply", cost: { microUsd: 0, complete: false } }),
  );
});

// fails if: the stream's signs of life do not push the idle limit back, so a generation that keeps sending for longer
// than the limit is aborted and generated again (review of #204, round 1)
it("a stream that keeps sending for longer than the idle limit is not aborted, and the reply is posted", async () => {
  const deps = makeTestDeps();
  const { request, owner, roomId, requestSeq } = await queuedRun(deps);
  // Four times the idle limit, a sign of life every fifth of it.
  const runtime = new FakeAgentRuntime().willStreamFor(2_000, 100, "a resposta longa");
  const worker = await runWorkerFor(env, runtime, { deps, settings: { streamIdleTimeoutMs: 500 } });

  const end = await worker.runUntil(async () => (await launched(request)).result());

  expect(end).toEqual({ outcome: "posted" });
  expect(runtime.abortedAt).toEqual([]);
  expect(runtime.calls).toHaveLength(1);
  expect(await agentMessages(deps, owner, roomId)).toEqual([{ text: "a resposta longa", replyToSeq: requestSeq }]);
});

// fails if: a stream that hangs on every attempt does not end the run failed with the reason timeout, with a single
// line of failure in the Room (#37 decision: expired is failed with timeout)
it("a stream that hangs on every attempt ends the run failed with timeout, posting nothing", async () => {
  const deps = makeTestDeps();
  const { request, owner, roomId } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime().willGenerateUntilAborted().willGenerateUntilAborted();
  const worker = await runWorkerFor(env, runtime, {
    deps,
    settings: { streamIdleTimeoutMs: 500, modelMaxAttempts: 2, modelRetryInitialMs: 100 },
  });

  const end = await worker.runUntil(async () => (await launched(request)).result());

  expect(end).toEqual({ outcome: "timeout" });
  expect(runtime.calls).toHaveLength(2);
  expect(await agentMessages(deps, owner, roomId)).toEqual([]);
  expect(await runStates(deps, owner, roomId)).toEqual([
    { status: "queued" },
    { status: "working" },
    { status: "failed", reason: "timeout", requestedBy: owner.userId },
  ]);
});

// fails if: an attempt of the model's turn that outlasts the activity's maximum time is not ended failed with
// timeout, or the Room gets more than one line of failure
it("a model's turn past the activity's maximum time ends the run failed with timeout and a single line", async () => {
  const deps = makeTestDeps();
  const { request, owner, roomId } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime().willWriteUntilAborted("devagar demais");
  const worker = await runWorkerFor(env, runtime, { deps, settings: { modelTimeoutMs: 1_500, modelMaxAttempts: 1 } });

  const end = await worker.runUntil(async () => (await launched(request)).result());

  expect(end).toEqual({ outcome: "timeout" });
  expect(await agentMessages(deps, owner, roomId)).toEqual([]);
  expect(await runStates(deps, owner, roomId)).toEqual([
    { status: "queued" },
    { status: "working" },
    { status: "failed", reason: "timeout", requestedBy: owner.userId },
  ]);
});

// fails if: an attempt that failed with its usage told (a 5xx) leaves the next attempt thinking a call was left
// open, so a run whose every call reported its cost says its cost is incomplete
it("a failure of the provider whose usage was told leaves the run's cost complete", async () => {
  const deps = makeTestDeps();
  const { request } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime().willFail(502, true).willReply("de novo", { costUsd: 0.03 });
  const worker = await runWorkerFor(env, runtime, { deps, settings: { modelRetryInitialMs: 100 } });

  const handle = await worker.runUntil(async () => {
    const handle = await launched(request);
    await handle.result();
    return handle;
  });

  expect(runtime.calls).toHaveLength(2);
  expect(await activityResults(handle)).toContainEqual(
    expect.objectContaining({ kind: "reply", cost: { microUsd: 30_000, complete: true } }),
  );
});
