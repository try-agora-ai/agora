import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps, unreachableDb } from "../../testing/deps.ts";
import { FakeAgentRuntime } from "../../testing/fakes/agent-runtime.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { listRunUsageEvents, recordRunCallUsage } from "../billing/index.ts";
import { generateRunReply } from "./generate-run-reply.ts";
import { listWorkspaceRuns } from "./list-workspace-runs.ts";
import { queueRuns } from "./queue-runs.ts";
import { attemptUsageRecorder, pendingCallsOf, recordLostRunCalls } from "./run-usage-events.ts";

// #1321 (ADR-0148): a usage event per call to the model of a Run, written by the model's turn as each call ends.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const budget = {
  limits: { maxSteps: 64, maxActiveMs: 1_800_000, maxCostMicroUsd: 5_000_000 },
  spent: { steps: 0, activeMs: 0, costMicroUsd: 0 },
  onSpent: () => undefined,
  unknownUsageCalls: 0,
  onProgress: () => undefined,
  contextTokens: 100_000,
  runWait: { pollMs: 2_000, maxMs: 600_000 },
  searchTopK: { fallback: 8, byModel: {} },
};

async function queuedRun(deps: TestDeps, account = ada, text = "@Atlas sum it up") {
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, account, text);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  return { owner, roomId, agentId, runId: run.runId };
}

async function runOf(deps: TestDeps, owner: AuthContext, runId: string) {
  const page = await listWorkspaceRuns(deps, owner, { limit: 10 });
  if (!page.ok) throw new Error(page.error.code);
  return page.value.runs.find((each) => each.id === runId);
}

// fails if: a call to the model leaves no event, an event misses a count, or the events of a Run do not add up to
// what the Run records it cost; or a Run by the subscription is recorded as by Agora's key
it("each call of a Run is one event, and the events add up to the Run's cost; the subscription's path is kept", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, runId } = await queuedRun(deps);
  const agentRuntime = new FakeAgentRuntime().willWork(3, "Done.", {
    inputTokens: 1000,
    cacheReadTokens: 200,
    cacheWriteTokens: 100,
    outputTokens: 500,
    reasoningTokens: 120,
    costUsd: 0.0061,
    billingPath: "subscription",
    priceVersion: "2026-11-24",
  });

  const reply = await generateRunReply({ ...deps, agentRuntime }, owner, {
    ...budget,
    runId,
    signal: new AbortController().signal,
    usageEvents: { attempt: "wf:1:1", multiplier: 3 },
  });

  expect(reply).toMatchObject({ ok: true, value: { kind: "finished" } });
  const events = await listRunUsageEvents(deps, owner, { runId });
  const call = {
    source: "run",
    runId,
    agentId,
    roomId,
    requestedBy: owner.userId,
    model: "test-small",
    inputTokens: 1000,
    cacheReadTokens: 200,
    cacheWriteTokens: 100,
    outputTokens: 500,
    reasoningTokens: 120,
    costMicroUsd: 6100,
    priceVersion: "2026-11-24",
    multiplier: 3,
    billingPath: "subscription",
    usageKnown: true,
  };
  expect(events).toMatchObject([
    { ...call, callIndex: 1, idempotencyKey: `run_${runId}:attempt:wf:1:1:call:1` },
    { ...call, callIndex: 2, idempotencyKey: `run_${runId}:attempt:wf:1:1:call:2` },
    { ...call, callIndex: 3, idempotencyKey: `run_${runId}:attempt:wf:1:1:call:3` },
  ]);
  expect(await runOf(deps, owner, runId)).toMatchObject({ costMicroUsd: 18_300, billingPath: "subscription" });
  expect(events.reduce((sum, event) => sum + event.costMicroUsd, 0)).toBe(18_300);
});

// fails if: the call the turn's signal aborted leaves no event, counts as known, or says it sent nothing
it("the call an abort cut short is recorded with unknown usage and the input it sent", async () => {
  const deps = makeTestDeps();
  const { owner, runId } = await queuedRun(deps);
  const agentRuntime = new FakeAgentRuntime().willTellRequests().willGenerateUntilAborted(1, {
    inputTokens: 3000,
    outputTokens: 40,
    costUsd: 0.002,
  });
  const abort = new AbortController();

  const generating = generateRunReply({ ...deps, agentRuntime }, owner, {
    ...budget,
    runId,
    signal: abort.signal,
    usageEvents: { attempt: "wf:1:1", multiplier: 3 },
  });
  await agentRuntime.modelCallsEnded(1);
  abort.abort();

  expect(await generating).toMatchObject({ ok: true, value: { kind: "aborted" } });
  expect(await listRunUsageEvents(deps, owner, { runId })).toMatchObject([
    { callIndex: 1, usageKnown: true, inputTokens: 3000, costMicroUsd: 2000 },
    // What the call before read and wrote, as the least the aborted one sent.
    { callIndex: 2, usageKnown: false, inputTokens: 3040, outputTokens: 0, costMicroUsd: 0, billingPath: null },
  ]);
  expect(await runOf(deps, owner, runId)).toMatchObject({ costMicroUsd: 2000, unknownUsageCalls: 1 });
});

// fails if: a word of the Room's conversation or of the reply reaches a usage event or its log line
it("no word of the conversation or of the reply reaches a usage event or the logs", async () => {
  const deps = makeTestDeps();
  const canary = "Quokka-1321-canary";
  const { owner, runId } = await queuedRun(deps, ada, `@Atlas the codename is ${canary}`);
  const agentRuntime = new FakeAgentRuntime().willWork(2, `It is ${canary}.`, { inputTokens: 10, costUsd: 0.001 });

  await generateRunReply({ ...deps, agentRuntime }, owner, {
    ...budget,
    runId,
    signal: new AbortController().signal,
    usageEvents: { attempt: "wf:1:1", multiplier: 3 },
  });

  const [call] = agentRuntime.calls;
  // The control: the model was sent the canary, so a clean record is the record's doing.
  expect(call?.messages.some((message) => message.includes(canary))).toBe(true);
  const events = await listRunUsageEvents(deps, owner, { runId });
  expect(events).toHaveLength(2);
  expect(JSON.stringify(events)).not.toContain(canary);
  // The two writes run side by side, and may end in either order.
  const recorded = deps.logger.lines
    .filter((line) => line.msg === "usage event recorded")
    .sort((a, b) => Number(a.call) - Number(b.call));
  expect(recorded).toEqual([
    expect.objectContaining({ source: "run", usageKnown: true, runId: `run_${runId}`, call: 1 }),
    expect.objectContaining({ source: "run", usageKnown: true, runId: `run_${runId}`, call: 2 }),
  ]);
  expect(JSON.stringify(deps.logger.lines)).not.toContain(canary);
});

/** A call's usage as the runtime reports it. */
const knownUsageOfRuntime = {
  inputTokens: 1000,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 100,
  totalTokens: 1100,
  costUsd: 0.003,
  billingPath: "api" as const,
  priceVersion: "2026-11-24",
};

const knownUsage = {
  known: true as const,
  inputTokens: 1000,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 100,
  reasoningTokens: 0,
  costMicroUsd: 3000,
  priceVersion: "2026-11-24",
  billingPath: "api" as const,
};

// fails if: the request a dead worker left in flight is lost, a call it had recorded is recorded again, or reading its
// heartbeat twice (the next attempt and the Run's end) records the open call twice
it("the request a dead worker's attempt left in flight is recorded unknown once, beside the calls it had recorded", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, runId } = await queuedRun(deps);
  const facts = { runId, agentId, roomId, requestedBy: owner.userId, model: "test-small", multiplier: 3 };
  // The dead attempt recorded its first call; the write of the second died with it; the third was in flight.
  await recordRunCallUsage(deps, owner, { ...facts, attempt: "wf:1:1", call: 1, usage: knownUsage });
  const lost = {
    runId,
    attempt: "wf:1:1",
    calls: 2,
    nextInputTokens: 2500,
    requestOpen: true,
    pending: [],
    workerDied: true,
    multiplier: 3,
  };

  expect(await recordLostRunCalls(deps, owner, lost)).toEqual({ known: 0, unknown: 2 });
  expect(await recordLostRunCalls(deps, owner, lost)).toEqual({ known: 0, unknown: 0 });

  expect(await listRunUsageEvents(deps, owner, { runId })).toMatchObject([
    { callIndex: 1, usageKnown: true, inputTokens: 1000, costMicroUsd: 3000 },
    { callIndex: 2, usageKnown: false, inputTokens: 0, costMicroUsd: 0 },
    { callIndex: 3, usageKnown: false, inputTokens: 2500, costMicroUsd: 0, model: "test-small" },
  ]);
});

// fails if: a worker that died between two requests (a tool running, the context being read, the reply being
// finished) gets an event for a call the provider never received (review of #1321, round 1)
it("a worker that died with no request in flight leaves no event for a call that never happened", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, runId } = await queuedRun(deps);
  const facts = { runId, agentId, roomId, requestedBy: owner.userId, model: "test-small", multiplier: 3 };
  await recordRunCallUsage(deps, owner, { ...facts, attempt: "wf:1:1", call: 1, usage: knownUsage });

  await recordLostRunCalls(deps, owner, {
    runId,
    attempt: "wf:1:1",
    calls: 1,
    nextInputTokens: 2500,
    requestOpen: false,
    pending: [],
    workerDied: true,
    multiplier: 3,
  });

  expect(await listRunUsageEvents(deps, owner, { runId })).toMatchObject([{ callIndex: 1, usageKnown: true }]);
});

// fails if: a call whose event failed to write is recorded by the retry under another key, or as unknown, so the paid
// call of the first attempt has no event and the events add up to less than the Run's cost (review of #1321, round 1)
it("a call whose write failed is recorded later under its own key, with the usage it had", async () => {
  const deps = makeTestDeps();
  const { owner, runId } = await queuedRun(deps);
  const states: Array<{ pending: unknown[] }> = [];
  // The Postgres is down for the write of the attempt's only call, and back for what comes after.
  const failing = attemptUsageRecorder(
    { ...deps, db: unreachableDb() },
    owner,
    { runId, agentId: "", roomId: "", requestedBy: owner.userId, model: "test-small" },
    { attempt: "wf:1:1", multiplier: 3, onCalls: (state) => states.push(state) },
    500,
  );
  failing.request();
  failing.known({ ...knownUsageOfRuntime, costUsd: 0.003 });
  await expect(failing.settled()).rejects.toThrow();
  const last = states.at(-1);
  expect(last).toMatchObject({ calls: 1, requestOpen: false, pending: [{ call: 1, usage: { known: true } }] });

  // What the attempt's last heartbeat carries, read back as Temporal hands it over; its turn ended, its worker alive.
  const pending = pendingCallsOf(JSON.parse(JSON.stringify(last?.pending)));
  expect(
    await recordLostRunCalls(deps, owner, {
      runId,
      attempt: "wf:1:1",
      calls: 1,
      nextInputTokens: 0,
      requestOpen: false,
      pending,
      workerDied: false,
      multiplier: 3,
    }),
  ).toEqual({ known: 1, unknown: 0 });

  expect(await listRunUsageEvents(deps, owner, { runId })).toMatchObject([
    {
      callIndex: 1,
      usageKnown: true,
      inputTokens: 1000,
      outputTokens: 100,
      costMicroUsd: 3000,
      billingPath: "api",
      idempotencyKey: `run_${runId}:attempt:wf:1:1:call:1`,
    },
  ]);
});

// fails if: an abort while no request is in flight (a tool running) is recorded as a call whose usage never arrived
it("an abort between two requests records no call", async () => {
  const deps = makeTestDeps();
  const { owner, runId } = await queuedRun(deps);
  const recorder = attemptUsageRecorder(
    deps,
    owner,
    { runId, agentId: "", roomId: "", requestedBy: owner.userId, model: "test-small" },
    { attempt: "wf:1:1", multiplier: 3 },
    500,
  );

  recorder.aborted();
  await recorder.settled();

  expect(await listRunUsageEvents(deps, owner, { runId })).toEqual([]);
});

// fails if: the lost calls of one workspace's Run can be recorded through another workspace
it("another workspace records no lost call of a Run that is not its own", async () => {
  const deps = makeTestDeps();
  const acme = await queuedRun(deps);
  const { owner: globex } = await roomWithAgent(deps, linus);
  const lost = {
    runId: acme.runId,
    attempt: "wf:1:1",
    calls: 0,
    nextInputTokens: 10,
    requestOpen: true,
    pending: [],
    workerDied: true,
    multiplier: 3,
  };

  expect(await recordLostRunCalls(deps, globex, lost)).toEqual({ known: 0, unknown: 0 });

  expect(await listRunUsageEvents(deps, acme.owner, { runId: acme.runId })).toEqual([]);
  expect(await listRunUsageEvents(deps, globex, { runId: acme.runId })).toEqual([]);
});

// fails if: a Run generated without `usageEvents` (a caller that does not bill) writes events with no attempt
it("a turn without usage events records none", async () => {
  const deps = makeTestDeps();
  const { owner, runId } = await queuedRun(deps);

  await generateRunReply(
    { ...deps, agentRuntime: new FakeAgentRuntime().willReply("Hi.", { costUsd: 0.001 }) },
    owner,
    {
      ...budget,
      runId,
      signal: new AbortController().signal,
    },
  );

  expect(await listRunUsageEvents(deps, owner, { runId })).toEqual([]);
});
