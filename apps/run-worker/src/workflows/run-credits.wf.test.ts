import { type RunRequest, runWorkflowId } from "@agora/contracts";
import {
  type AuthContext,
  createTemporalRunLauncher,
  findCreditBalance,
  grantCredits,
  listRoomEvents,
  queueRuns,
  setWorkspacePlan,
} from "@agora/domain";
import { FakeAgentRuntime, makeTestDeps, roomWithAgent } from "@agora/domain/testing";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { afterAll, beforeAll, expect, it } from "vitest";
import { runWorkerFor, startTemporal, untilStarted } from "../testing/temporal.ts";

// #1332 (ADR-0151): with the switch on, a Run whose workspace runs out of credits ends the call in progress and stops
// before the next, posting nothing, as at any limit of the Run (ADR-0036); its reservation goes back at its end.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const ON = { enforcement: "on" as const, runReserveMillicredits: 5_000 };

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

/** Ada's Room with Atlas, her workspace on a plan with `millicredits`, and a Run admitted for her request. */
async function admittedRun(deps: TestDeps, millicredits: number) {
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  await setWorkspacePlan(deps, owner, { plan: "enterprise", actor: "operator:test" });
  await grantCredits(deps, owner, {
    kind: "top_up",
    amountMillicredits: millicredits,
    expiresAt: null,
    source: "operator",
    actor: "operator:test",
    idempotencyKey: "test-credits",
  });
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (run?.status !== "queued") throw new Error("the run was not admitted");
  const request: RunRequest = {
    runId: run.runId,
    roomId,
    agentId,
    workspaceId: owner.workspaceId,
    requestedBy: owner.userId,
    role: owner.role,
  };
  return { owner, roomId, request };
}

async function runToEnd(request: RunRequest): Promise<unknown> {
  await launcher.launch(request);
  await untilStarted(env, request.runId);
  return env.client.workflow.getHandle(runWorkflowId(request.runId)).result();
}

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

// fails if: a Run goes on calling the model once its workspace's credits are gone, posts what it had, keeps its
// reservation after its end, or leaves the balance more than one call below zero
it("credits that run out in the middle of a Run end the call in progress and stop it before the next, posting nothing", async () => {
  const deps = makeTestDeps({ billing: ON });
  // 55 credits: the reservation of 5 and 50 more. Each call costs US$ 0.10 × 3, 30 credits.
  const { owner, roomId, request } = await admittedRun(deps, 55_000);
  const runtime = new FakeAgentRuntime().willWork(5, "never posted", { costUsd: 0.1 });
  const worker = await runWorkerFor(env, runtime, { deps });

  const end = await worker.runUntil(runToEnd(request));

  expect(end).toEqual({ outcome: "credit_limit" });
  expect(runtime.modelCalls).toBe(2);
  expect(await roomLog(deps, owner, roomId)).toEqual({
    agentMessages: [],
    states: ["queued", "working", "limit_reached:credit_limit"],
  });
  expect(await findCreditBalance(deps, owner)).toMatchObject({
    availableMillicredits: -5_000,
    reservedMillicredits: 0,
  });
});

// fails if: a reply that fits the workspace's credits is held back, or its reservation is kept after the Run
it("a Run within its workspace's credits posts its reply and gives its reservation back", async () => {
  const deps = makeTestDeps({ billing: ON });
  const { owner, roomId, request } = await admittedRun(deps, 100_000);
  // Two calls of US$ 0.01 × 3: 6 credits.
  const runtime = new FakeAgentRuntime().willWork(2, "a reply that fits", { costUsd: 0.01 });
  const worker = await runWorkerFor(env, runtime, { deps });

  await worker.runUntil(runToEnd(request));

  expect((await roomLog(deps, owner, roomId)).agentMessages).toEqual(["a reply that fits"]);
  expect(await findCreditBalance(deps, owner)).toMatchObject({
    availableMillicredits: 94_000,
    reservedMillicredits: 0,
  });
});
