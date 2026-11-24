import { type RunRequest, runWorkflowId } from "@agora/contracts";
import {
  type AuthContext,
  createTemporalRunLauncher,
  listRunUsageEvents,
  listWorkspaceRuns,
  queueRuns,
} from "@agora/domain";
import { FakeAgentRuntime, makeTestDeps, roomWithAgent } from "@agora/domain/testing";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { afterAll, beforeAll, expect, it } from "vitest";
import { defaultSettings, runWorkerFor, startTemporal, untilStarted } from "../testing/temporal.ts";
import { workflowInterceptorModules, workflowsPath } from "../worker.ts";

// #22: a finished run keeps, durably, what it took: its time, steps, tokens, cost, model and how it ended.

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
async function queuedRun(deps: TestDeps): Promise<{ request: RunRequest; owner: AuthContext }> {
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  return {
    owner,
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

/** The workspace's runs as its Owner reads them. */
async function runsOf(deps: TestDeps, owner: AuthContext) {
  const listed = await listWorkspaceRuns(deps, owner, { limit: 10 });
  if (!listed.ok) throw new Error(listed.error.code);
  return listed.value.runs;
}

// fails if: a done run does not keep its steps, its tokens (the cached ones counted in the input), its cost in
// millionths of a dollar, its model, its agent's version, who asked and how it ended (the first test of #22)
it("a finished run records its duration, steps, tokens and cost", async () => {
  const deps = makeTestDeps();
  const { request, owner } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime().willWork(2, "Friday.", {
    inputTokens: 1000,
    outputTokens: 500,
    cacheReadTokens: 200,
    cacheWriteTokens: 100,
    totalTokens: 1800,
    costUsd: 0.0061,
  });
  const worker = await runWorkerFor(env, runtime, { deps });

  await worker.runUntil(runToEnd(request));

  const runs = await runsOf(deps, owner);
  expect(runs).toHaveLength(1);
  const [run] = runs;
  expect(run).toMatchObject({
    id: request.runId,
    status: "done",
    outcome: "posted",
    model: "test-small",
    requestedBy: owner.userId,
    steps: 2,
    inputTokens: 2600,
    outputTokens: 1000,
    costMicroUsd: 12200,
  });
  expect(run?.agentVersionId).toMatch(/^[0-9a-f-]{36}$/);
  expect(run?.finishedAt).toBeInstanceOf(Date);
  expect(run?.durationMs).toBeGreaterThanOrEqual(0);
  expect(run?.activeMs).toBeGreaterThanOrEqual(0);
});

// fails if: a run stopped at a limit does not keep the limit as its code, nor the steps it spent getting there
it("a run stopped at its limit of steps records the limit and the steps it spent", async () => {
  const deps = makeTestDeps();
  const { request, owner } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime().willWork(5, "never posted", { outputTokens: 10, costUsd: 0.001 });
  const worker = await runWorkerFor(env, runtime, {
    deps,
    settings: { limits: { ...defaultSettings().limits, maxSteps: 2 } },
  });

  await worker.runUntil(runToEnd(request));

  expect(await runsOf(deps, owner)).toMatchObject([
    { status: "limit_reached", outcome: "step_limit", steps: 2, outputTokens: 20, costMicroUsd: 2000 },
  ]);
});

// fails if: a failed run does not keep why it failed as a code
it("a run the provider refused records model_refused as its reason", async () => {
  const deps = makeTestDeps();
  const { request, owner } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime().willFail(401, false);
  const worker = await runWorkerFor(env, runtime, { deps });

  await worker.runUntil(runToEnd(request));

  expect(await runsOf(deps, owner)).toMatchObject([
    { status: "failed", outcome: "model_refused", modelFailureReason: null },
  ]);
});

// fails if: a run that failed before reaching the provider, because Agora could not authenticate with it, does not keep
// the closed reason, so Runs and the Room blame the model (#1157)
it("a run whose subscription auth could not be derived records oauth_auth as its model failure reason", async () => {
  const deps = makeTestDeps();
  const { request, owner } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime().willFailBeforeAnswer("oauth_auth");
  const worker = await runWorkerFor(env, runtime, { deps });

  await worker.runUntil(runToEnd(request));

  expect(await runsOf(deps, owner)).toMatchObject([
    { status: "failed", outcome: "model_refused", modelFailureReason: "oauth_auth" },
  ]);
});

// fails if: a run cancelled after writing (#37) does not keep how it ended, or is not reported when it ends, so the
// metrics and the workspace's daily cost alert never hear of it
it("a cancelled run records cancelled with its partial posted, and is reported as it ends", async () => {
  const deps = makeTestDeps();
  const { request, owner } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime().willWriteUntilAborted("Friday, after");
  const worker = await runWorkerFor(env, runtime, { deps, settings: { dailyCostAlertMicroUsd: 0 } });

  await worker.runUntil(async () => {
    await launcher.launch(request);
    await untilStarted(env, request.runId);
    const handle = env.client.workflow.getHandle(runWorkflowId(request.runId));
    await runtime.partialWritten();
    await expect
      .poll(async () => (await handle.describe()).raw.pendingActivities?.[0]?.lastHeartbeatTime ?? null, {
        timeout: 10_000,
      })
      .not.toBeNull();
    await handle.cancel();
    await handle.result().catch(() => undefined);
  });

  expect(await runsOf(deps, owner)).toMatchObject([
    { status: "cancelled", outcome: "partial_posted", unknownUsageCalls: 1 },
  ]);
  expect(deps.logger.lines.filter((line) => line.msg === "workspace daily run cost above threshold")).toHaveLength(1);
});

// fails if: a call whose usage never arrived (#37: a stream aborted for its silence) leaves no trace in the run's
// record, so its cost reads as complete, on a run that posted and on one that failed alike
it.each([
  ["stalls once, then posts", 1, { status: "done", outcome: "posted", unknownUsageCalls: 1 }],
  ["stalls on both attempts", 2, { status: "failed", outcome: "timeout", unknownUsageCalls: 2 }],
] as const)("a run whose stream %s records the calls whose usage is unknown", async (_, stalls, record) => {
  const deps = makeTestDeps();
  const { request, owner } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime().willGenerateUntilAborted();
  if (stalls === 2) runtime.willGenerateUntilAborted();
  else runtime.willReply("Friday.", { outputTokens: 5, costUsd: 0.001 });
  const worker = await runWorkerFor(env, runtime, {
    deps,
    settings: { streamIdleTimeoutMs: 500, modelMaxAttempts: 2, modelRetryInitialMs: 100 },
  });

  await worker.runUntil(runToEnd(request));

  expect(await runsOf(deps, owner)).toMatchObject([record]);
});

// fails if: a model's turn retried after its stream stalled records again the calls its first attempt made, loses the
// call the stall cut short, or a replay of the Run's workflow records any event; or the known events do not add up to
// what the Run records it cost (#1321)
it("a retried model's turn records each call once, the stalled one unknown, and a replay of the run records none", async () => {
  const deps = makeTestDeps();
  const { request, owner } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime()
    .willTellRequests()
    .willGenerateUntilAborted(2, { inputTokens: 1000, outputTokens: 100, costUsd: 0.003 })
    .willWork(2, "Friday.", { inputTokens: 800, outputTokens: 50, costUsd: 0.002, billingPath: "api" });
  const worker = await runWorkerFor(env, runtime, {
    deps,
    settings: { streamIdleTimeoutMs: 500, modelMaxAttempts: 2, modelRetryInitialMs: 100 },
  });

  await worker.runUntil(runToEnd(request));
  const history = await env.client.workflow.getHandle(runWorkflowId(request.runId)).fetchHistory();
  await Worker.runReplayHistory(
    { workflowsPath, interceptors: { workflowModules: workflowInterceptorModules } },
    history,
  );

  // Both attempts read the test's clock, so the events are read by their key: attempt, then call.
  const events = (await listRunUsageEvents(deps, owner, { runId: request.runId })).sort((a, b) =>
    a.idempotencyKey.localeCompare(b.idempotencyKey),
  );
  const attempts = [...new Set(events.map((event) => event.idempotencyKey.split(":call:")[0]))];
  expect(attempts).toHaveLength(2);
  expect(attempts.map((attempt) => attempt?.split(":").at(-1))).toEqual(["1", "2"]);
  const byAttempt = (index: number) =>
    events
      .filter((event) => event.idempotencyKey.startsWith(`${attempts[index]}:call:`))
      .map(({ callIndex, usageKnown, costMicroUsd }) => ({ callIndex, usageKnown, costMicroUsd }));
  expect(byAttempt(0)).toEqual([
    { callIndex: 1, usageKnown: true, costMicroUsd: 3000 },
    { callIndex: 2, usageKnown: true, costMicroUsd: 3000 },
    { callIndex: 3, usageKnown: false, costMicroUsd: 0 },
  ]);
  expect(byAttempt(1)).toEqual([
    { callIndex: 1, usageKnown: true, costMicroUsd: 2000 },
    { callIndex: 2, usageKnown: true, costMicroUsd: 2000 },
  ]);
  expect(events.every((event) => event.multiplier === 3)).toBe(true);
  expect(await runsOf(deps, owner)).toMatchObject([
    { status: "done", outcome: "posted", costMicroUsd: 10_000, unknownUsageCalls: 1 },
  ]);
});
