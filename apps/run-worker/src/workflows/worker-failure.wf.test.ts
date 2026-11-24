import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { type RunRequest, runWorkflowId } from "@agora/contracts";
import {
  type AuthContext,
  createTemporalRunLauncher,
  listRoomEvents,
  listRunUsageEvents,
  listWorkspaceRuns,
  queueRuns,
} from "@agora/domain";
import { FakeAgentRuntime, makeTestDeps, roomWithAgent, testWorkerConnections } from "@agora/domain/testing";
import { defaultPayloadConverter } from "@temporalio/common";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { defaultSettings, runWorkerFor, startTemporal, untilStarted } from "../testing/temporal.ts";

// #18: a run survives the worker that executes it. The generation starts over on another worker (pi does not resume
// one), and the run still ends with a single reply.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };

let env: TestWorkflowEnvironment;
let launcher: ReturnType<typeof createTemporalRunLauncher>;
const children: ChildProcess[] = [];
beforeAll(async () => {
  env = await startTemporal();
  launcher = createTemporalRunLauncher({ address: env.address, namespace: env.namespace ?? "default" });
});
afterEach(() => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
});
afterAll(async () => {
  await launcher?.close();
  await env?.teardown();
});

async function queuedRun(deps: TestDeps): Promise<{ request: RunRequest; owner: AuthContext; roomId: string }> {
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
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
  return { request, owner, roomId };
}

/** The texts of the agents' messages in the Room: each reply of a run (#19). */
async function agentReplies(deps: TestDeps, owner: AuthContext, roomId: string): Promise<string[]> {
  const log = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  if (!log.ok) throw new Error(log.error.code);
  return log.value.events.flatMap((event) =>
    event.type === "message.posted" && event.author.type === "agent" ? [event.payload.text] : [],
  );
}

async function runStatuses(deps: TestDeps, owner: AuthContext, roomId: string): Promise<string[]> {
  const log = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  if (!log.ok) throw new Error(log.error.code);
  return log.value.events.flatMap((event) => (event.type === "run.state_changed" ? [event.payload.status] : []));
}

/** Starts the doomed worker in its own process; resolves with it and a function that waits for one of its lines. */
async function startDoomedWorker(
  heartbeatTimeoutMs: number,
  {
    settings = {},
    modelCalls = 0,
  }: { settings?: Partial<ReturnType<typeof defaultSettings>>; modelCalls?: number } = {},
) {
  const script = fileURLToPath(new URL("../testing/doomed-worker.ts", import.meta.url));
  const input = {
    address: env.address,
    namespace: env.namespace ?? "default",
    ...testWorkerConnections(),
    settings: { ...defaultSettings(), heartbeatTimeoutMs, ...settings },
    modelCalls,
  };
  const child = spawn(process.execPath, [script, JSON.stringify(input)], { stdio: ["ignore", "pipe", "inherit"] });
  children.push(child);
  const lines = createInterface({ input: child.stdout });
  const seen = new Set<string>();
  const waiters = new Map<string, () => void>();
  lines.on("line", (line) => {
    seen.add(line);
    waiters.get(line)?.();
  });
  const said = (line: string) =>
    seen.has(line) ? Promise.resolve() : new Promise<void>((resolve) => waiters.set(line, resolve));
  await said("ready");
  return { child, said };
}

// fails if: a worker killed in the middle of a generation leaves its run unfinished, or the run ends with two replies
it("killing the worker during the generation leads another worker to finish the run, with a single reply", async () => {
  const deps = makeTestDeps();
  const { request, owner, roomId } = await queuedRun(deps);
  // The heartbeat timeout is what tells Temporal the worker is gone: short here, so the test does not wait 30 s.
  const doomed = await startDoomedWorker(3_000);
  await launcher.launch(request);
  await doomed.said("generating");

  doomed.child.kill("SIGKILL");
  await once(doomed.child, "exit");
  const survivor = new FakeAgentRuntime().willReply("from the second worker");
  const worker = await runWorkerFor(env, survivor, { deps });
  const reply = await worker.runUntil(env.client.workflow.getHandle(runWorkflowId(request.runId)).result());

  expect(reply).toEqual({ outcome: "posted" });
  expect(await agentReplies(deps, owner, roomId)).toEqual(["from the second worker"]);
  expect(survivor.calls).toHaveLength(1);
  expect(await runStatuses(deps, owner, roomId)).toEqual(["queued", "working", "done"]);
  const history = await env.client.workflow.getHandle(runWorkflowId(request.runId)).fetchHistory();
  const attempts = (history.events ?? []).flatMap((event) =>
    event.activityTaskStartedEventAttributes ? [event.activityTaskStartedEventAttributes.attempt] : [],
  );
  // ADR-0072: startup is local; the model retries after the dead worker, then the post.
  expect(attempts).toEqual([2, 1]);
  const local = (history.events ?? []).flatMap((event) => {
    const marker = event.markerRecordedEventAttributes;
    const payload = marker?.details?.data?.payloads?.[0];
    return marker?.markerName === "core_local_activity" && payload
      ? [defaultPayloadConverter.fromPayload<{ activity_type: string }>(payload).activity_type]
      : [];
  });
  expect(local).toEqual(["runSettings", "markRunWorking", "beginGeneration"]);
});

// fails if: a worker shutting down keeps the generation to itself, or the attempt it gives up is not retried elsewhere
it("a worker shut down during the generation stops it at once, and another worker finishes the run", async () => {
  const deps = makeTestDeps();
  const { request, owner, roomId } = await queuedRun(deps);
  const leaving = new FakeAgentRuntime().willGenerateUntilAborted();
  const first = await runWorkerFor(env, leaving, { deps });
  const firstRunning = first.run();
  await launcher.launch(request);
  await untilStarted(env, request.runId);
  await leaving.callStarted(1);

  first.shutdown();
  await firstRunning;
  const staying = new FakeAgentRuntime().willReply("from the worker that stayed");
  const second = await runWorkerFor(env, staying, { deps });
  const reply = await second.runUntil(env.client.workflow.getHandle(runWorkflowId(request.runId)).result());

  expect(leaving.abortedAt).toHaveLength(1);
  expect(reply).toEqual({ outcome: "posted" });
  expect(await agentReplies(deps, owner, roomId)).toEqual(["from the worker that stayed"]);
  expect(await runStatuses(deps, owner, roomId)).toEqual(["queued", "working", "done"]);
});

// fails if: what a run spent is kept only in the memory of the worker that ran it, so a worker that dies resets its
// steps and the run gets its whole limit again (#20)
it("killing the worker in the middle of a run keeps its steps: the next worker only makes the ones left", async () => {
  const deps = makeTestDeps();
  const { request, owner, roomId } = await queuedRun(deps);
  const limits = { ...defaultSettings().limits, maxSteps: 5 };
  const doomed = await startDoomedWorker(3_000, { settings: { limits }, modelCalls: 3 });
  await launcher.launch(request);
  await doomed.said("generating");
  // Killed only once the server holds the three steps in the attempt's heartbeat: before that they were not durable.
  const handle = env.client.workflow.getHandle(runWorkflowId(request.runId));
  const heartbeatSteps = async () => {
    const [payload] = (await handle.describe()).raw.pendingActivities?.[0]?.heartbeatDetails?.payloads ?? [];
    return payload ? defaultPayloadConverter.fromPayload<{ steps: number }>(payload).steps : 0;
  };
  await expect.poll(heartbeatSteps, { timeout: 10_000 }).toBe(3);

  doomed.child.kill("SIGKILL");
  await once(doomed.child, "exit");
  const survivor = new FakeAgentRuntime().willWork(5, "never posted", { costUsd: 0.01 });
  const worker = await runWorkerFor(env, survivor, { deps, settings: { limits } });
  const end = await worker.runUntil(handle.result());

  expect(end).toEqual({ outcome: "step_limit" });
  expect(survivor.modelCalls).toBe(2);
  expect(await agentReplies(deps, owner, roomId)).toEqual([]);
  expect(await runStatuses(deps, owner, roomId)).toEqual(["queued", "working", "limit_reached"]);
});

// fails if: the cost a run spent is not read back from the heartbeat of the attempt before, so a worker that dies
// gives the next one its whole limit of cost again (review of #198, round 2)
it("killing the worker in the middle of a run keeps its cost: the next worker only spends what is left", async () => {
  const deps = makeTestDeps();
  const { request, owner, roomId } = await queuedRun(deps);
  // The doomed worker's three calls cost US$ 0.01 each: US$ 0.03 of a ceiling of US$ 0.05.
  const limits = { ...defaultSettings().limits, maxCostMicroUsd: 50_000 };
  const doomed = await startDoomedWorker(3_000, { settings: { limits }, modelCalls: 3 });
  await launcher.launch(request);
  await doomed.said("generating");
  const handle = env.client.workflow.getHandle(runWorkflowId(request.runId));
  const heartbeatCost = async () => {
    const [payload] = (await handle.describe()).raw.pendingActivities?.[0]?.heartbeatDetails?.payloads ?? [];
    return payload ? defaultPayloadConverter.fromPayload<{ costMicroUsd: number }>(payload).costMicroUsd : 0;
  };
  await expect.poll(heartbeatCost, { timeout: 10_000 }).toBe(30_000);

  doomed.child.kill("SIGKILL");
  await once(doomed.child, "exit");
  const survivor = new FakeAgentRuntime().willWork(5, "never posted", { costUsd: 0.01 });
  const worker = await runWorkerFor(env, survivor, { deps, settings: { limits } });
  const end = await worker.runUntil(handle.result());

  expect(end).toEqual({ outcome: "cost_limit" });
  expect(survivor.modelCalls).toBe(2);
  expect(await agentReplies(deps, owner, roomId)).toEqual([]);
  expect(await runStatuses(deps, owner, roomId)).toEqual(["queued", "working", "limit_reached"]);
});

// fails if: the heartbeat during a call to the model repeats what the run spent before it, so a worker killed in the
// middle of the call gives the next one back the time it worked (review of #198, round 1)
it("killing the worker in the middle of a call to the model keeps the time it worked: the next one is at the limit", async () => {
  const deps = makeTestDeps();
  const { request, owner, roomId } = await queuedRun(deps);
  const limits = { ...defaultSettings().limits, maxActiveMs: 2_000 };
  const doomed = await startDoomedWorker(3_000, { settings: { limits, heartbeatIntervalMs: 200 } });
  await launcher.launch(request);
  await doomed.said("generating");
  const handle = env.client.workflow.getHandle(runWorkflowId(request.runId));
  const heartbeatActiveMs = async () => {
    const [payload] = (await handle.describe()).raw.pendingActivities?.[0]?.heartbeatDetails?.payloads ?? [];
    return payload ? defaultPayloadConverter.fromPayload<{ activeMs: number }>(payload).activeMs : 0;
  };
  await expect.poll(heartbeatActiveMs, { timeout: 10_000 }).toBeGreaterThanOrEqual(2_000);

  doomed.child.kill("SIGKILL");
  await once(doomed.child, "exit");
  const survivor = new FakeAgentRuntime().willReply("never posted");
  const worker = await runWorkerFor(env, survivor, { deps, settings: { limits } });
  const end = await worker.runUntil(handle.result());

  expect(end).toEqual({ outcome: "active_time_limit" });
  expect(survivor.calls).toHaveLength(0);
  expect(await agentReplies(deps, owner, roomId)).toEqual([]);
  expect(await runStatuses(deps, owner, roomId)).toEqual(["queued", "working", "limit_reached"]);
});

// fails if: the call to the model a dead worker left open, paid and never reported, is not counted, so the run's
// cost looks complete (#37, item 3); #1321: or the next attempt does not record its usage event, as unknown
it("killing the worker in the middle of a call to the model leaves the run's cost marked incomplete", async () => {
  const deps = makeTestDeps();
  const { request, owner } = await queuedRun(deps);
  const doomed = await startDoomedWorker(3_000, { settings: { heartbeatIntervalMs: 200 } });
  await launcher.launch(request);
  await doomed.said("generating");
  const handle = env.client.workflow.getHandle(runWorkflowId(request.runId));
  // Killed once the server holds a heartbeat of the open call: before that, nothing says the call was made. #1321: one
  // that says the request is in flight, which the next attempt records as a call whose usage never arrived.
  await expect
    .poll(
      async () => {
        const [payload] = (await handle.describe()).raw.pendingActivities?.[0]?.heartbeatDetails?.payloads ?? [];
        return payload ? defaultPayloadConverter.fromPayload<{ requestOpen?: boolean }>(payload).requestOpen : null;
      },
      { timeout: 10_000 },
    )
    .toBe(true);

  doomed.child.kill("SIGKILL");
  await once(doomed.child, "exit");
  const survivor = new FakeAgentRuntime().willReply("from the second worker", { costUsd: 0.02 });
  const worker = await runWorkerFor(env, survivor, { deps });
  await worker.runUntil(handle.result());

  const history = await handle.fetchHistory();
  const results = (history.events ?? []).flatMap((event) =>
    (event.activityTaskCompletedEventAttributes?.result?.payloads ?? []).map((payload) =>
      defaultPayloadConverter.fromPayload(payload),
    ),
  );
  expect(results).toContainEqual(
    expect.objectContaining({ kind: "reply", cost: { microUsd: 20_000, complete: false } }),
  );
  // The dead worker's clock is the system's and the test's is fixed: read by the key, the dead attempt's first.
  const events = (await listRunUsageEvents(deps, owner, { runId: request.runId })).sort((a, b) =>
    a.idempotencyKey.localeCompare(b.idempotencyKey),
  );
  expect(events.map(({ callIndex, usageKnown, costMicroUsd }) => ({ callIndex, usageKnown, costMicroUsd }))).toEqual([
    { callIndex: 1, usageKnown: false, costMicroUsd: 0 },
    { callIndex: 1, usageKnown: true, costMicroUsd: 20_000 },
  ]);
  expect(events[0]?.idempotencyKey).toMatch(/:1:call:1$/);
  expect(events[1]?.idempotencyKey).toMatch(/:2:call:1$/);
});

// fails if: the call a dead worker left open on the model's last attempt is counted only by an attempt that never
// comes, nor what that attempt spent, so the failed run's cost reads as complete and short (review of #204, round 1)
it("killing the worker on the model's last attempt records the open call as unknown and what the attempt spent", async () => {
  const deps = makeTestDeps();
  const { request, owner } = await queuedRun(deps);
  const settings = { modelMaxAttempts: 1, heartbeatIntervalMs: 200 };
  const doomed = await startDoomedWorker(3_000, { settings, modelCalls: 2 });
  await launcher.launch(request);
  await doomed.said("generating");
  const handle = env.client.workflow.getHandle(runWorkflowId(request.runId));
  // Killed once the server holds a heartbeat of the third call, open: the two before it cost US$ 0.01 each.
  const heartbeat = async () => {
    const [payload] = (await handle.describe()).raw.pendingActivities?.[0]?.heartbeatDetails?.payloads ?? [];
    return payload
      ? defaultPayloadConverter.fromPayload<{ steps: number; callOpen: boolean; requestOpen?: boolean }>(payload)
      : null;
  };
  await expect.poll(heartbeat, { timeout: 10_000 }).toMatchObject({ steps: 2, callOpen: true, requestOpen: true });

  doomed.child.kill("SIGKILL");
  await once(doomed.child, "exit");
  // No attempt is left: the survivor only runs the workflow to its end.
  const worker = await runWorkerFor(env, new FakeAgentRuntime(), { deps, settings });
  const end = await worker.runUntil(handle.result());

  expect(end).toEqual({ outcome: "timeout" });
  const listed = await listWorkspaceRuns(deps, owner, { limit: 10 });
  if (!listed.ok) throw new Error(listed.error.code);
  expect(listed.value.runs).toMatchObject([
    { status: "failed", outcome: "timeout", unknownUsageCalls: 1, steps: 2, costMicroUsd: 20_000 },
  ]);
  // #1321: the two calls the dead worker made keep their events, and the Run's end records the open one, unknown. The
  // dead worker's clock is the system's and the test's is fixed, so the events are read in the order of their calls.
  const events = (await listRunUsageEvents(deps, owner, { runId: request.runId })).sort(
    (a, b) => a.callIndex - b.callIndex,
  );
  expect(events.map(({ callIndex, usageKnown, costMicroUsd }) => ({ callIndex, usageKnown, costMicroUsd }))).toEqual([
    { callIndex: 1, usageKnown: true, costMicroUsd: 10_000 },
    { callIndex: 2, usageKnown: true, costMicroUsd: 10_000 },
    { callIndex: 3, usageKnown: false, costMicroUsd: 0 },
  ]);
  expect(events.reduce((sum, event) => sum + event.costMicroUsd, 0)).toBe(20_000);
});
