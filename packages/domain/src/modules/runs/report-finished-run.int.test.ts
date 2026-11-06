import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeAgentRuntime } from "../../testing/fakes/agent-runtime.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { createConversation } from "../rooms/index.ts";
import { changeRunState } from "./change-run-state.ts";
import { endCancelledRun } from "./end-cancelled-run.ts";
import { endRunWithoutReply } from "./end-run-without-reply.ts";
import { generateRunReply } from "./generate-run-reply.ts";
import { getWorkspaceRun } from "./get-workspace-run.ts";
import { listWorkspaceRuns } from "./list-workspace-runs.ts";
import { queueRuns } from "./queue-runs.ts";
import { reportFinishedRun } from "./report-finished-run.ts";
import { postMessageAndRequestRuns } from "./request-runs.ts";

// #22: a finished run is reported once it ends: what the metrics count, and the alert of the workspace's daily cost.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const ALERT = "workspace daily run cost above threshold";

function depsAt(iso: string) {
  let now = new Date(iso);
  const deps = makeTestDeps({ clock: { now: () => now } });
  return { deps, at: (next: string) => (now = new Date(next)) };
}

type TestDeps = ReturnType<typeof makeTestDeps>;

/** A run of Atlas that cost `costUsd` in one call to the model, then stopped before posting. */
async function runThatCost(
  deps: TestDeps,
  scene: { owner: AuthContext; roomId: string; agentId: string },
  triggerSeq: number,
  costUsd: number,
): Promise<string> {
  const [run] = await queueRuns(deps, scene.owner, { ...scene, triggerSeq, agentIds: [scene.agentId] });
  const runId = run?.runId ?? "";
  await changeRunState(deps, scene.owner, { runId, status: "working" });
  const runtime = new FakeAgentRuntime().willReply("unposted", {
    inputTokens: 1000,
    outputTokens: 500,
    cacheReadTokens: 200,
    costUsd,
  });
  await generateRunReply({ ...deps, agentRuntime: runtime }, scene.owner, {
    runId,
    contextTokens: 10_000,
    runWait: { pollMs: 2_000, maxMs: 600_000 },
    searchTopK: { fallback: 8, byModel: {} },
    signal: new AbortController().signal,
    limits: { maxSteps: 64, maxActiveMs: 1_800_000, maxCostMicroUsd: 5_000_000 },
    spent: { steps: 0, activeMs: 0, costMicroUsd: 0 },
    onSpent: () => undefined,
    unknownUsageCalls: 0,
    onProgress: () => undefined,
  });
  const ended = await endRunWithoutReply(deps, scene.owner, { runId, outcome: "agent_not_in_room" });
  if (!ended.ok) throw new Error(ended.error.code);
  return runId;
}

/** The alerts logged, with their fields only. */
const alerts = (deps: TestDeps) =>
  deps.logger.lines
    .filter((line) => line.msg === ALERT)
    .map(({ workspaceId, day, costMicroUsd, thresholdMicroUsd }) => ({
      workspaceId,
      day,
      costMicroUsd,
      thresholdMicroUsd,
    }));

// fails if: the report of a finished run misses its state, model or what it spent, or says something of a run that
// has not finished
it("a finished run is reported with its state, model, workspace and what it spent", async () => {
  const { deps, at } = depsAt("2026-03-01T10:00:00.000Z");
  const scene = await roomWithAgent(deps, ada);
  at("2026-03-01T10:00:00.000Z");
  const [queued] = await queueRuns(deps, scene.owner, { ...scene, triggerSeq: 99, agentIds: [scene.agentId] });
  const runId = await runThatCost(deps, scene, scene.requestSeq, 0.25);
  at("2026-03-01T10:00:00.000Z");

  const report = await reportFinishedRun(deps, scene.owner, { runId, dailyCostAlertMicroUsd: 20_000_000 });

  expect(report).toEqual({
    workspaceId: `workspace_${scene.owner.workspaceId}`,
    status: "done",
    outcome: "agent_not_in_room",
    model: "test-small",
    durationMs: 0,
    activeMs: 0,
    steps: 1,
    inputTokens: 1200,
    outputTokens: 500,
    costMicroUsd: 250_000,
  });
  expect(
    await reportFinishedRun(deps, scene.owner, { runId: queued?.runId ?? "", dailyCostAlertMicroUsd: 20_000_000 }),
  ).toBeUndefined();
});

// fails if: a cancelled run (#37) is left out of the metrics, or reported without what it spent before it stopped
it("a cancelled run is reported as cancelled, with what it spent before it stopped", async () => {
  const { deps, at } = depsAt("2026-03-01T10:00:00.000Z");
  const scene = await roomWithAgent(deps, ada);
  const [queued] = await queueRuns(deps, scene.owner, {
    ...scene,
    agentIds: [scene.agentId],
    triggerSeq: scene.requestSeq,
  });
  const runId = queued?.runId ?? "";
  await changeRunState(deps, scene.owner, { runId, status: "working" });
  const runtime = new FakeAgentRuntime().willReply("a first step", {
    inputTokens: 300,
    outputTokens: 40,
    costUsd: 0.05,
  });
  await generateRunReply({ ...deps, agentRuntime: runtime }, scene.owner, {
    runId,
    contextTokens: 10_000,
    runWait: { pollMs: 2_000, maxMs: 600_000 },
    searchTopK: { fallback: 8, byModel: {} },
    signal: new AbortController().signal,
    limits: { maxSteps: 64, maxActiveMs: 1_800_000, maxCostMicroUsd: 5_000_000 },
    spent: { steps: 0, activeMs: 0, costMicroUsd: 0 },
    onSpent: () => undefined,
    unknownUsageCalls: 0,
    onProgress: () => undefined,
  });
  at("2026-03-01T10:00:03.000Z");
  const ended = await endCancelledRun(deps, scene.owner, { runId, text: "A versão nova" });
  if (!ended.ok) throw new Error(ended.error.code);

  const report = await reportFinishedRun(deps, scene.owner, { runId, dailyCostAlertMicroUsd: 20_000_000 });

  expect(report).toMatchObject({
    status: "cancelled",
    outcome: "partial_posted",
    durationMs: 3000,
    steps: 1,
    inputTokens: 300,
    outputTokens: 40,
    costMicroUsd: 50_000,
  });
});

// fails if: the alert is not raised when the day's runs pass the threshold, is raised again the same day, counts
// another workspace's runs, or is not raised on the next day
it("the workspace's daily cost alert is raised once a day, when its runs of the day pass the threshold", async () => {
  const { deps, at } = depsAt("2026-03-01T10:00:00.000Z");
  const acme = await roomWithAgent(deps, ada);
  const globex = await roomWithAgent(deps, linus);
  const report = (scene: typeof acme, runId: string) =>
    reportFinishedRun(deps, scene.owner, { runId, dailyCostAlertMicroUsd: 1_000_000 });

  await report(globex, await runThatCost(deps, globex, globex.requestSeq, 0.9));
  await report(acme, await runThatCost(deps, acme, acme.requestSeq, 0.6));
  expect(alerts(deps)).toEqual([]);

  await report(acme, await runThatCost(deps, acme, acme.requestSeq + 1, 0.5));
  await report(acme, await runThatCost(deps, acme, acme.requestSeq + 2, 0.5));
  expect(alerts(deps)).toEqual([
    {
      workspaceId: `workspace_${acme.owner.workspaceId}`,
      day: "2026-03-01",
      costMicroUsd: 1_100_000,
      thresholdMicroUsd: 1_000_000,
    },
  ]);

  at("2026-03-02T09:00:00.000Z");
  await report(acme, await runThatCost(deps, acme, acme.requestSeq + 3, 1.5));
  expect(alerts(deps).map((alert) => alert.day)).toEqual(["2026-03-01", "2026-03-02"]);
});

// fails if: personal runs disappear from metrics/daily spend, or become visible in the Owner's run list
it("personal runs contribute to metrics and the daily cost alert while staying outside the Owner's screens", async () => {
  const { deps } = depsAt("2026-03-01T10:00:00.000Z");
  const acme = await roomWithAgent(deps, ada);
  const other = await roomWithAgent(deps, linus);
  await runThatCost(deps, other, other.requestSeq, 0.9);
  await runThatCost(deps, acme, acme.requestSeq, 0.5);
  const conversation = await createConversation(deps, acme.owner, {});
  if (!conversation.ok) throw new Error(conversation.error.code);
  await postMessageAndRequestRuns(deps, acme.owner, {
    roomId: conversation.value.id,
    eventId: randomUUID(),
    text: "private cost question",
  });
  const request = deps.runLauncher.launched.at(-1);
  if (!request) throw new Error("No personal run");
  const runId = await runThatCost(
    deps,
    { owner: acme.owner, roomId: conversation.value.id, agentId: request.agentId },
    1,
    0.6,
  );
  const report = await reportFinishedRun(deps, acme.owner, { runId, dailyCostAlertMicroUsd: 1_000_000 });
  expect(report).toMatchObject({
    workspaceId: `workspace_${acme.owner.workspaceId}`,
    steps: 1,
    costMicroUsd: 600_000,
    model: "test-small",
  });
  expect(alerts(deps)).toEqual([
    {
      workspaceId: `workspace_${acme.owner.workspaceId}`,
      day: "2026-03-01",
      costMicroUsd: 1_100_000,
      thresholdMicroUsd: 1_000_000,
    },
  ]);
  const list = await listWorkspaceRuns(deps, acme.owner, { limit: 50 });
  expect(list.ok && list.value.runs.map((run) => run.id)).not.toContain(runId);
  expect(await getWorkspaceRun(deps, acme.owner, { runId })).toEqual({ ok: false, error: { code: "run_not_found" } });
  expect(await reportFinishedRun(deps, other.owner, { runId, dailyCostAlertMicroUsd: 1 })).toBeUndefined();
  expect(JSON.stringify(deps.logger.lines)).not.toContain("private cost question");
});
