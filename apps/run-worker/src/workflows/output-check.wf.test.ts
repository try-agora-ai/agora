import { type RunRequest, runWorkflowId } from "@agora/contracts";
import {
  type AuthContext,
  createTemporalRunLauncher,
  listOutputChecks,
  listRoomEvents,
  OutputCheckerError,
  queueRuns,
} from "@agora/domain";
import {
  collectionInRoom,
  FakeAgentRuntime,
  FakeOutputChecker,
  makeTestDeps,
  roomWithAgent,
} from "@agora/domain/testing";
import { defaultPayloadConverter } from "@temporalio/common";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { afterAll, beforeAll, expect, it } from "vitest";
import { runWorkerFor, startTemporal, untilStarted } from "../testing/temporal.ts";

// #302: the Output Checker in shadow. After a reply posted with sources, a step of its own asks the classifier whether
// the chunks support the reply and records its verdict in the log of audit; the post never waits for it, and nothing
// it answers changes the Room. Against Temporal's development server, with a faked model, Core and classifier.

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

/** Ada's Room with Atlas and a Collection with the launch plan, and a run queued for her request. */
async function queuedRun(deps: TestDeps): Promise<{ request: RunRequest; owner: AuthContext }> {
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada, "@Atlas when do we ship?");
  await collectionInRoom(deps, owner, roomId, {
    name: "Launch",
    source: { name: "Acme Notion", kind: "notion" },
    documents: [
      {
        documentId: "page-launch-plan",
        title: "Launch plan",
        text: "We ship on Friday, after the review.",
        sourceUrl: "https://www.notion.so/acme/launch-plan",
      },
    ],
  });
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
  return { request, owner };
}

/** The refs the search gave the model, in its order. */
const refsIn = (output: string) => [...output.matchAll(/ref="([^"]+)"/g)].map((match) => match[1]);

/** A model that searches the Collection and cites the first chunk it found. */
const citingRuntime = () =>
  new FakeAgentRuntime().willCallTool(
    "search_library",
    { query: "when do we ship" },
    (output) => `We ship on Friday :cite[${refsIn(output)[0]}].`,
  );

/** Launches the run and waits for its workflow's end. */
const launched = (request: RunRequest) => async () => {
  await launcher.launch(request);
  await untilStarted(env, request.runId);
  return env.client.workflow.getHandle(runWorkflowId(request.runId)).result();
};

// fails if: a reply posted with sources is not scored, the classifier does not get the reply as posted and the chunk
// the run received, or its verdict is not recorded with the score and the latency in the log of audit
it("a reply posted with sources records the classifier's verdict", async () => {
  const deps = makeTestDeps();
  const { request, owner } = await queuedRun(deps);
  const checker = new FakeOutputChecker().willReturn({ verdict: "supported", score: 0.92 });
  const worker = await runWorkerFor(env, citingRuntime(), { deps, outputChecker: checker });

  const end = await worker.runUntil(launched(request));

  expect(end).toEqual({ outcome: "posted" });
  expect(checker.calls).toEqual([
    { reply: "We ship on Friday :cite[1].", sources: ["We ship on Friday, after the review."] },
  ]);
  expect(await listOutputChecks(deps, owner, { runId: request.runId })).toEqual([
    { type: "output_check.passed", score: 0.92, latencyMs: 0, reason: null },
  ]);
});

/** The Room's log, every event as the members read it. */
async function roomLog(deps: TestDeps, owner: AuthContext, roomId: string) {
  const log = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  if (!log.ok) throw new Error(log.error.code);
  return log.value.events;
}

/** The names of the activities the run's workflow scheduled, in order. */
async function stepsOf(request: RunRequest): Promise<string[]> {
  const history = await env.client.workflow.getHandle(runWorkflowId(request.runId)).fetchHistory();
  return (history.events ?? []).flatMap((event) => {
    const name = event.activityTaskScheduledEventAttributes?.activityType?.name;
    const marker = event.markerRecordedEventAttributes;
    const payload = marker?.details?.data?.payloads?.[0];
    if (marker?.markerName === "core_local_activity" && payload) {
      const local = defaultPayloadConverter.fromPayload<{ activity_type: string }>(payload).activity_type;
      return local === "runSettings" ? [] : [local];
    }
    return name ? [name] : [];
  });
}

// fails if: a reply that cites nothing is sent to the classifier, or something is recorded for it
it("a reply posted without sources does not call the classifier", async () => {
  const deps = makeTestDeps();
  const { request, owner } = await queuedRun(deps);
  const checker = new FakeOutputChecker();
  const worker = await runWorkerFor(env, new FakeAgentRuntime().willReply("Friday."), {
    deps,
    outputChecker: checker,
  });

  const end = await worker.runUntil(launched(request));

  expect(end).toEqual({ outcome: "posted" });
  expect(checker.calls).toEqual([]);
  expect(await stepsOf(request)).toEqual(["markRunWorking", "beginGeneration", "generateReplyV3", "postGatedReplyV3"]);
  expect(await listOutputChecks(deps, owner, { runId: request.runId })).toEqual([]);
});

// fails if: an unsupported verdict is not recorded as flagged, or it changes anything the Room sees
it("an unsupported verdict is recorded as flagged and changes nothing in the Room", async () => {
  const deps = makeTestDeps();
  const { request, owner } = await queuedRun(deps);
  const answer = Promise.withResolvers<void>();
  const checker = new FakeOutputChecker().willWaitFor(answer.promise, { verdict: "unsupported", score: 0.15 });
  const worker = await runWorkerFor(env, citingRuntime(), { deps, outputChecker: checker });

  let before: Awaited<ReturnType<typeof roomLog>> = [];
  const end = await worker.runUntil(async () => {
    const result = launched(request)();
    await checker.calledTimes(1);
    before = await roomLog(deps, owner, request.roomId);
    answer.resolve();
    return result;
  });

  expect(end).toEqual({ outcome: "posted" });
  expect(await listOutputChecks(deps, owner, { runId: request.runId })).toEqual([
    { type: "output_check.flagged", score: 0.15, latencyMs: 0, reason: null },
  ]);
  // The Room as it was when the classifier was asked: the reply posted, the run done, nothing after.
  expect(before.slice(-2).map((event) => event.type)).toEqual(["message.posted", "run.state_changed"]);
  expect(await roomLog(deps, owner, request.roomId)).toEqual(before);
});

// fails if: a classifier that keeps failing records nothing, records something other than a failure with `error`, is
// not tried a second time, or the run does not stay done with its reply posted
it("a classifier that fails records output_check.failed, and the run stays done and posted", async () => {
  const deps = makeTestDeps();
  const { request, owner } = await queuedRun(deps);
  const checker = new FakeOutputChecker()
    .willFail(new OutputCheckerError("The classifier failed with status 500"))
    .willFail(new OutputCheckerError("The classifier failed with status 500"));
  const worker = await runWorkerFor(env, citingRuntime(), { deps, outputChecker: checker });

  const end = await worker.runUntil(launched(request));

  expect(end).toEqual({ outcome: "posted" });
  expect(checker.calls).toHaveLength(2);
  expect(await listOutputChecks(deps, owner, { runId: request.runId })).toEqual([
    { type: "output_check.failed", score: null, latencyMs: 0, reason: "error" },
  ]);
  const states = (await roomLog(deps, owner, request.roomId)).flatMap((event) =>
    event.type === "run.state_changed" ? [event.payload.status] : [],
  );
  expect(states).toEqual(["queued", "working", "done"]);
});

// fails if: the post waits for the classifier, or a classifier that takes 30 s records anything but a failure with
// `timeout`
it("a classifier that takes 30 s does not delay the post and records output_check.failed with timeout", async () => {
  const deps = makeTestDeps();
  const { request, owner } = await queuedRun(deps);
  const verdict = { verdict: "supported", score: 1 } as const;
  const checker = new FakeOutputChecker().willTake(30_000, verdict).willTake(30_000, verdict);
  const worker = await runWorkerFor(env, citingRuntime(), {
    deps,
    outputChecker: checker,
    settings: { outputCheck: { timeoutMs: 300 } },
  });

  const end = await worker.runUntil(async () => {
    const result = launched(request)();
    // The classifier was asked, and has not answered: the reply is in the Room already.
    await checker.calledTimes(1);
    const replies = (await roomLog(deps, owner, request.roomId)).filter(
      (event) => event.type === "message.posted" && event.author.type === "agent",
    );
    expect(replies).toHaveLength(1);
    expect(await listOutputChecks(deps, owner, { runId: request.runId })).toEqual([]);
    return result;
  });

  expect(end).toEqual({ outcome: "posted" });
  expect(checker.calls).toHaveLength(2);
  expect(await listOutputChecks(deps, owner, { runId: request.runId })).toEqual([
    { type: "output_check.failed", score: null, latencyMs: 0, reason: "timeout" },
  ]);
});

// fails if: without OUTPUT_CHECKER_MODEL the workflow schedules the classifier's step, or anything is recorded
it("with the Output Checker off, the run posts as before and nothing is called", async () => {
  const deps = makeTestDeps();
  const { request, owner } = await queuedRun(deps);
  const worker = await runWorkerFor(env, citingRuntime(), { deps });

  const end = await worker.runUntil(launched(request));

  expect(end).toEqual({ outcome: "posted" });
  expect(await stepsOf(request)).toEqual(["markRunWorking", "beginGeneration", "generateReplyV3", "postGatedReplyV3"]);
  expect(await listOutputChecks(deps, owner, { runId: request.runId })).toEqual([]);
});
