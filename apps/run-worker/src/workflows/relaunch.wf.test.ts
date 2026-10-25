import { roomScheduleWorkflowId, runWorkflowId } from "@agora/contracts";
import {
  type AuthContext,
  createTemporalRunLauncher,
  listRoomEvents,
  postMessageAndRequestRuns,
  relaunchQueuedRuns,
} from "@agora/domain";
import { FakeAgentRuntime, makeTestDeps, mentionOf, roomWithAgent } from "@agora/domain/testing";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { afterAll, beforeAll, expect, it } from "vitest";
import { runWorkerFor, startTemporal } from "../testing/temporal.ts";

// ADR-0034: the run's row is the outbox of its launch. A run whose launch failed after its message was announced is
// launched again by the worker's sweep, against Temporal's development server, without the client doing anything.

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

/** The deps with the clock at `iso`; makeTestDeps' clock stays at 2026-01-01T00:00:00Z, when the run is asked for. */
const at = (deps: TestDeps, iso: string) => ({ ...deps, clock: { now: () => new Date(iso) } });

async function roomLog(deps: TestDeps, owner: AuthContext, roomId: string) {
  const log = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  if (!log.ok) throw new Error(log.error.code);
  return log.value.events;
}

// fails if: a run whose launch failed once its message was stored and announced stays queued until someone resends
// the message, or two sweeps that both find it without a workflow run the agent twice
it("a run whose launch failed after its message was announced is run once by two racing sweeps, with no resend", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada, "we ship on Friday");
  const runtime = new FakeAgentRuntime().willReply("Friday.");
  const worker = await runWorkerFor(env, runtime, { deps });
  const unreachable = { ...launcher, launch: () => Promise.reject(new Error("Temporal is out of reach")) };

  const text = "@Atlas when do we ship?";
  const posted = await postMessageAndRequestRuns({ ...deps, runLauncher: unreachable }, owner, {
    roomId,
    eventId: crypto.randomUUID(),
    text,
    ...mentionOf(text, agentId),
  });
  // What the client confirms its message by: the message is in the Room's log, and its run is queued.
  const announced = await roomLog(deps, owner, roomId);
  const message = announced.find((event) => event.type === "message.posted" && event.payload.text === text);
  const queued = announced.find((event) => event.type === "run.state_changed");
  const runId = queued?.type === "run.state_changed" ? queued.payload.runId : "";

  // Both sweeps ask Temporal before either launches: both find no workflow, and both launch.
  let asked = 0;
  const { promise: barrier, resolve: bothAsked } = Promise.withResolvers<void>();
  const racing = {
    ...launcher,
    isLaunched: async (run: { runId: string; roomId: string }) => {
      const answer = await launcher.isLaunched(run);
      asked += 1;
      if (asked === 2) bothAsked();
      await barrier;
      return answer;
    },
  };
  const later = { ...at(deps, "2026-01-01T00:00:06.000Z"), runLauncher: racing };
  const relaunched = await worker.runUntil(async () => {
    const sweeps = await Promise.all([
      relaunchQueuedRuns(later, { queuedForMs: 5_000 }),
      relaunchQueuedRuns(later, { queuedForMs: 5_000 }),
    ]);
    await env.client.workflow.getHandle(roomScheduleWorkflowId(roomId)).result();
    await env.client.workflow.getHandle(runWorkflowId(runId)).result();
    return sweeps;
  });

  // The message is stored, so it answers success (orchestrator's decision on #19); the run waits for the sweep.
  expect(posted.ok).toBe(true);
  expect(message).toBeDefined();
  expect(relaunched).toEqual([1, 1]);
  expect(runtime.calls).toHaveLength(1);
  const statuses = (await roomLog(deps, owner, roomId)).flatMap((event) =>
    event.type === "run.state_changed" ? [event.payload.status] : [],
  );
  expect(statuses).toEqual(["queued", "working", "done"]);
  const executions = [];
  for await (const execution of env.client.workflow.list({ query: `WorkflowId = "${runWorkflowId(runId)}"` })) {
    executions.push(execution.runId);
  }
  expect(executions).toHaveLength(1);
});
