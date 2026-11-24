import { randomUUID } from "node:crypto";
import { type RunRequest, runWorkflowId, toPublicId } from "@agora/contracts";
import {
  createTemporalRunLauncher,
  grantCredits,
  listRoomEvents,
  queueRuns,
  setWorkspacePlan,
  stopRun,
} from "@agora/domain";
import { FakeAgentRuntime, makeTestDeps, roomWithAgents } from "@agora/domain/testing";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { afterAll, beforeAll, expect, it } from "vitest";
import { runWorkerFor, startTemporal } from "../testing/temporal.ts";

// #1369 (ADR-0164): with the switch on, a Run past its workspace's limit of Runs working at once waits queued and works
// once a place is free: nothing it was asked is lost.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const ONE_AT_A_TIME = { enforcement: "on" as const, runReserveMillicredits: 5_000, workspaceMaxWorkingRuns: 1 };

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

// fails if: the second Run works beside the first past the limit, fails instead of waiting, or never works at all
it("a Run past the workspace's limit waits queued while another works, then works and posts its reply", async () => {
  const deps = makeTestDeps({ billing: ONE_AT_A_TIME });
  const { owner, roomId, agentIds, requestSeq } = await roomWithAgents(deps, ada, ["Atlas", "Iris"]);
  await setWorkspacePlan(deps, owner, { plan: "enterprise", actor: "operator:test" });
  await grantCredits(deps, owner, {
    kind: "top_up",
    amountMillicredits: 1_000_000,
    expiresAt: null,
    source: "operator",
    actor: "operator:test",
    idempotencyKey: "test-credits",
  });
  const runs = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds });
  const { promise: gate, resolve: release } = Promise.withResolvers<void>();
  const runtime = new FakeAgentRuntime().willReplyAfter(gate, "the first reply").willReply("the second reply");
  const worker = await runWorkerFor(env, runtime, { deps });
  const requests: RunRequest[] = runs.map((run) => ({
    runId: run.runId,
    roomId,
    agentId: run.agentId,
    workspaceId: owner.workspaceId,
    requestedBy: owner.userId,
    role: owner.role,
  }));

  await worker.runUntil(async () => {
    for (const request of requests) await launcher.launch(request);
    await runtime.callStarted(1);
    // The second Run asked for its place while the first works, and was told to wait.
    await expect
      .poll(() => deps.logger.lines.filter((line) => line.msg === "run start deferred").length, { timeout: 30_000 })
      .toBeGreaterThan(0);
    expect(runtime.calls).toHaveLength(1);
    release();
    await Promise.all(requests.map((request) => env.client.workflow.getHandle(runWorkflowId(request.runId)).result()));
  });

  const log = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  if (!log.ok) throw new Error(log.error.code);
  const replies = log.value.events.flatMap((event) =>
    event.type === "message.posted" && event.author.type === "agent" ? [event.payload.text] : [],
  );
  expect(replies).toEqual(["the first reply", "the second reply"]);
});

// fails if: a Run removed from the queue while it waits for a place keeps waiting until the other Run ends
it("a Run removed from the queue while it waits for a place ends removed, as the other Run still works", async () => {
  const deps = makeTestDeps({ billing: ONE_AT_A_TIME });
  const { owner, roomId, agentIds, requestSeq } = await roomWithAgents(deps, ada, ["Atlas", "Iris"]);
  await setWorkspacePlan(deps, owner, { plan: "enterprise", actor: "operator:test" });
  await grantCredits(deps, owner, {
    kind: "top_up",
    amountMillicredits: 1_000_000,
    expiresAt: null,
    source: "operator",
    actor: "operator:test",
    idempotencyKey: "test-credits",
  });
  const runs = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds });
  const { promise: gate, resolve: release } = Promise.withResolvers<void>();
  const runtime = new FakeAgentRuntime().willReplyAfter(gate, "the first reply");
  const worker = await runWorkerFor(env, runtime, { deps });
  const requests: RunRequest[] = runs.map((run) => ({
    runId: run.runId,
    roomId,
    agentId: run.agentId,
    workspaceId: owner.workspaceId,
    requestedBy: owner.userId,
    role: owner.role,
  }));

  await worker.runUntil(async () => {
    for (const request of requests) await launcher.launch(request);
    await runtime.callStarted(1);
    await expect
      .poll(() => deps.logger.lines.filter((line) => line.msg === "run start deferred").length, { timeout: 30_000 })
      .toBeGreaterThan(0);
    const deferred = deps.logger.lines.find((line) => line.msg === "run start deferred")?.runId;
    const waiting = requests.find((request) => toPublicId("run", request.runId) === deferred);
    if (!waiting) throw new Error("no Run waits");
    const stopped = await stopRun(deps, owner, { roomId, runId: waiting.runId, eventId: randomUUID() });
    if (!stopped.ok) throw new Error(stopped.error.code);

    // The first Run is still held at its model's turn: no place has been freed.
    expect(await env.client.workflow.getHandle(runWorkflowId(waiting.runId)).result()).toEqual({
      outcome: "removed_from_queue",
    });
    release();
    await Promise.all(requests.map((request) => env.client.workflow.getHandle(runWorkflowId(request.runId)).result()));
  });
});
