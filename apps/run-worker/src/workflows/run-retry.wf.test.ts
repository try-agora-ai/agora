import { agentQueueWorkflowId, type RunRequest, runWorkflowId } from "@agora/contracts";
import { createTemporalRunLauncher, listRoomEvents, queueRuns, retryRun } from "@agora/domain";
import { FakeAgentRuntime, makeTestDeps, roomWithAgent } from "@agora/domain/testing";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { afterAll, beforeAll, expect, it } from "vitest";
import { runWorkerFor, startTemporal } from "../testing/temporal.ts";

// #233: "Try again" on the line of a run that failed launches a new run for the same message, through the agent's
// queue as every run (ADR-0034), and its reply enters the Room once.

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

/** Launches the run through its agent's queue and waits for its end. */
async function runToEnd(request: RunRequest): Promise<unknown> {
  await launcher.launch(request);
  await env.client.workflow.getHandle(agentQueueWorkflowId(request.roomId, request.agentId)).result();
  return env.client.workflow.getHandle(runWorkflowId(request.runId)).result();
}

// fails if: the run launched again does not answer the message the failed run was asked by, posts more than once
// when its launch is repeated (two clicks, the sweep), or the failed run's own workflow runs again
it("a run tried again after the provider failed posts its reply once, answering the same message", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  const failed: RunRequest = {
    runId: run?.runId ?? "",
    roomId,
    agentId,
    workspaceId: owner.workspaceId,
    requestedBy: owner.userId,
    role: owner.role,
  };
  const runtime = new FakeAgentRuntime().willFail(503, true).willReply("Friday, as planned.");
  const worker = await runWorkerFor(env, runtime, { deps, settings: { modelMaxAttempts: 1 } });

  const ends = await worker.runUntil(async () => {
    const first = await runToEnd(failed);
    const retried = await retryRun(deps, owner, { roomId, runId: failed.runId });
    if (!retried.ok) throw new Error(retried.error.code);
    // The API launched it through the fake launcher of the test deps; it is launched here for real, twice.
    const [request] = deps.runLauncher.launched.filter((launched) => launched.runId === retried.value.runId);
    if (!request) throw new Error("the retried run was not launched");
    const second = await runToEnd(request);
    const again = await runToEnd(request);
    await runToEnd(failed);
    return { first, second, again, retryOf: request.retryOf };
  });

  expect(ends).toEqual({
    first: { outcome: "model_unavailable" },
    second: { outcome: "posted" },
    again: { outcome: "posted" },
    retryOf: failed.runId,
  });
  expect(runtime.calls).toHaveLength(2);
  const log = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  if (!log.ok) throw new Error(log.error.code);
  expect(
    log.value.events.flatMap((event) =>
      event.type === "message.posted" && event.author.type === "agent" ? [event.payload] : [],
    ),
  ).toEqual([{ text: "Friday, as planned.", replyToSeq: requestSeq }]);
});
