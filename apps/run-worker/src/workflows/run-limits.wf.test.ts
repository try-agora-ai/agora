import { type RunRequest, runWorkflowId } from "@agora/contracts";
import { type AuthContext, createTemporalRunLauncher, listRoomEvents, queueRuns } from "@agora/domain";
import { FakeAgentRuntime, makeTestDeps, roomWithAgent } from "@agora/domain/testing";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { afterAll, beforeAll, expect, it } from "vitest";
import { defaultSettings, runWorkerFor, startTemporal, untilStarted } from "../testing/temporal.ts";

// #20: every run ends on its own, at one of its limits or when the provider keeps failing, and posts nothing then.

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

/** Launches the run through its Room's schedule and waits for its end. */
async function runToEnd(request: RunRequest): Promise<unknown> {
  await launcher.launch(request);
  await untilStarted(env, request.runId);
  return env.client.workflow.getHandle(runWorkflowId(request.runId)).result();
}

/**
 * What the Room's log holds of the run: the agents' messages, and each state, with its reason when it has one: a run
 * that stopped at a limit says which, and one that failed says not why, which stays in its record (ADR-0040).
 */
async function roomLog(deps: TestDeps, owner: AuthContext, roomId: string) {
  const log = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  if (!log.ok) throw new Error(log.error.code);
  return {
    agentMessages: log.value.events.flatMap((event) =>
      event.type === "message.posted" && event.author.type === "agent" ? [event.payload.text] : [],
    ),
    states: log.value.events.flatMap((event) =>
      event.type === "run.state_changed"
        ? ["reason" in event.payload ? `${event.payload.status}:${event.payload.reason}` : event.payload.status]
        : [],
    ),
  };
}

const withLimits = (limits: Partial<ReturnType<typeof defaultSettings>["limits"]>) => ({
  limits: { ...defaultSettings().limits, ...limits },
});

// fails if: a run goes on calling the model past its limit of steps, posts what it had, or does not end limit_reached
// with the limit it reached (the first test of #20)
it("a run with its limit of steps reduced to 2 ends limit_reached, without posting", async () => {
  const deps = makeTestDeps();
  const { request, owner, roomId } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime().willWork(5, "never posted");
  const worker = await runWorkerFor(env, runtime, { deps, settings: withLimits({ maxSteps: 2 }) });

  const end = await worker.runUntil(runToEnd(request));

  expect(end).toEqual({ outcome: "step_limit" });
  expect(runtime.modelCalls).toBe(2);
  expect(await roomLog(deps, owner, roomId)).toEqual({
    agentMessages: [],
    states: ["queued", "working", "limit_reached:step_limit"],
  });
});

// fails if: the cost of each call to the model is not summed and compared with the limit before the next call
it("a run whose calls to the model cost past its reduced limit ends limit_reached, without posting", async () => {
  const deps = makeTestDeps();
  const { request, owner, roomId } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime().willWork(5, "never posted", { costUsd: 0.3 });
  const worker = await runWorkerFor(env, runtime, { deps, settings: withLimits({ maxCostMicroUsd: 500_000 }) });

  const end = await worker.runUntil(runToEnd(request));

  expect(end).toEqual({ outcome: "cost_limit" });
  expect(runtime.modelCalls).toBe(2);
  expect(await roomLog(deps, owner, roomId)).toEqual({
    agentMessages: [],
    states: ["queued", "working", "limit_reached:cost_limit"],
  });
});

// fails if: a reply whose last call to the model took the run past its limit of cost is posted, because only a
// runtime that stopped is checked against the limits (review of #198, round 1)
it("a reply whose last call to the model passes the limit of cost ends limit_reached, without posting", async () => {
  const deps = makeTestDeps();
  const { request, owner, roomId } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime().willReply("bought past the ceiling", { costUsd: 1 });
  const worker = await runWorkerFor(env, runtime, { deps, settings: withLimits({ maxCostMicroUsd: 500_000 }) });

  const end = await worker.runUntil(runToEnd(request));

  expect(end).toEqual({ outcome: "cost_limit" });
  expect(await roomLog(deps, owner, roomId)).toEqual({
    agentMessages: [],
    states: ["queued", "working", "limit_reached:cost_limit"],
  });
});

// fails if: a reply that spent exactly up to a limit, without passing it, is thrown away
it("a reply whose last call to the model reaches the limit of steps exactly is posted", async () => {
  const deps = makeTestDeps();
  const { request, owner, roomId } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime().willWork(2, "the second step's reply");
  const worker = await runWorkerFor(env, runtime, { deps, settings: withLimits({ maxSteps: 2 }) });

  const end = await worker.runUntil(runToEnd(request));

  expect(end).toEqual({ outcome: "posted" });
  expect(await roomLog(deps, owner, roomId)).toEqual({
    agentMessages: ["the second step's reply"],
    states: ["queued", "working", "done"],
  });
});

// fails if: the cost is summed in floating point, so 25 calls of US$ 0.20 come to 5.000000000000002 and a reply that
// spent exactly the ceiling of US$ 5 is thrown away (review of #198, round 2)
it("a reply whose calls to the model cost exactly the limit of cost is posted", async () => {
  const deps = makeTestDeps();
  const { request, owner, roomId } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime().willWork(25, "the reply within the ceiling", { costUsd: 0.2 });
  // The worker's default limits, read from the configuration as in production: 64 steps and US$ 5.
  const worker = await runWorkerFor(env, runtime, { deps, settings: defaultSettings() });

  const end = await worker.runUntil(runToEnd(request));

  expect(end).toEqual({ outcome: "posted" });
  expect(runtime.modelCalls).toBe(25);
  expect(await roomLog(deps, owner, roomId)).toEqual({
    agentMessages: ["the reply within the ceiling"],
    states: ["queued", "working", "done"],
  });
});

/** A clock that moves `stepMs` forward each time it is read: each call to the model takes time. */
const tickingClock = (stepMs: number) => {
  let at = Date.parse("2026-01-01T00:00:00.000Z");
  return {
    now: () => {
      at += stepMs;
      return new Date(at);
    },
  };
};

// fails if: the time of the model's turn is not counted as active work, or not compared with the limit before the
// next call
it("a run whose active work passes its reduced limit of time ends limit_reached, without posting", async () => {
  const deps = makeTestDeps({ clock: tickingClock(1_000) });
  const { request, owner, roomId } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime().willWork(50, "never posted");
  const worker = await runWorkerFor(env, runtime, { deps, settings: withLimits({ maxActiveMs: 5_000 }) });

  const end = await worker.runUntil(runToEnd(request));

  expect(end).toEqual({ outcome: "active_time_limit" });
  expect(runtime.modelCalls).toBeLessThan(50);
  expect(await roomLog(deps, owner, roomId)).toEqual({
    agentMessages: [],
    states: ["queued", "working", "limit_reached:active_time_limit"],
  });
});

// fails if: a failure of the provider that lasts is not retried up to the maximum, fails the workflow instead of
// ending the run failed, or puts anything in the Room's conversation (#20, items 4 and 5)
it("a provider failing on every attempt is retried up to the maximum, and the run ends failed, posting nothing", async () => {
  const deps = makeTestDeps();
  const { request, owner, roomId } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime()
    .willFail(500, true)
    .willFail(503, true)
    .willFail(429, true)
    .willFail(500, true);
  const worker = await runWorkerFor(env, runtime, { deps, settings: { modelRetryInitialMs: 50 } });

  const end = await worker.runUntil(runToEnd(request));

  expect(end).toEqual({ outcome: "model_unavailable" });
  expect(runtime.calls).toHaveLength(4);
  expect(await roomLog(deps, owner, roomId)).toEqual({
    agentMessages: [],
    states: ["queued", "working", "failed"],
  });
});

// fails if: a refusal of the provider (401) is retried, paying for nothing, or does not end the run failed
it("a refusal of the provider is not retried, and the run ends failed, posting nothing", async () => {
  const deps = makeTestDeps();
  const { request, owner, roomId } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime().willFail(401, false).willReply("never");
  const worker = await runWorkerFor(env, runtime, { deps });

  const end = await worker.runUntil(runToEnd(request));

  expect(end).toEqual({ outcome: "model_refused" });
  expect(runtime.calls).toHaveLength(1);
  expect(await roomLog(deps, owner, roomId)).toEqual({
    agentMessages: [],
    states: ["queued", "working", "failed"],
  });
});

// fails if: the model's turn is retried at once or at a fixed pace, or with Temporal's default of unlimited attempts,
// instead of the decision of #20: 4 attempts, the wait doubling from 2 seconds
it("the model's turn is retried 4 times at most, waiting from 2 seconds and doubling", async () => {
  const deps = makeTestDeps();
  const { request } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime().willReply("first time");
  const worker = await runWorkerFor(env, runtime, { deps });

  await worker.runUntil(runToEnd(request));

  const history = await env.client.workflow.getHandle(runWorkflowId(request.runId)).fetchHistory();
  const policies = (history.events ?? []).flatMap((event) => {
    const scheduled = event.activityTaskScheduledEventAttributes;
    // #386: a run started now generates by `generateReplyV2`, with the same policy.
    return scheduled?.activityType?.name === "generateReplyV2" ? [scheduled.retryPolicy] : [];
  });
  expect(policies).toHaveLength(1);
  expect(policies[0]).toMatchObject({
    maximumAttempts: 4,
    initialInterval: { seconds: expect.anything(), nanos: 0 },
    backoffCoefficient: 2,
  });
  expect(Number(policies[0]?.initialInterval?.seconds)).toBe(2);
});

// fails if: a run that runs past its total time is never ended, or does not end failed with the reason timeout (#20,
// item 6: the safety net, longer than the limit of active work)
it("a run whose model's turn outlasts the run's total time ends failed with timeout, posting nothing", async () => {
  const deps = makeTestDeps();
  const { request, owner, roomId } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime().willGenerateUntilAborted();
  const worker = await runWorkerFor(env, runtime, {
    deps,
    settings: { maxDurationMs: 2_000, heartbeatIntervalMs: 500 },
  });

  const end = await worker.runUntil(runToEnd(request));

  expect(end).toEqual({ outcome: "timeout" });
  expect(runtime.abortedAt).toHaveLength(1);
  expect(await roomLog(deps, owner, roomId)).toEqual({
    agentMessages: [],
    states: ["queued", "working", "failed"],
  });
});
