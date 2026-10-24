import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { agentQueueWorkflowId, RUN_TASK_QUEUE, type RunRequest, runWorkflowId } from "@agora/contracts";
import {
  type AuthContext,
  createTemporalRunLauncher,
  linkCollection,
  listRoomEvents,
  listRunsNeedingAttention,
  queueRuns,
  unlinkCollection,
} from "@agora/domain";
import {
  collectionInRoom,
  FakeAgentRuntime,
  FakeOutputChecker,
  makeTestDeps,
  roomWithAgent,
} from "@agora/domain/testing";
import { CancelledFailure } from "@temporalio/common";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createActivities } from "../activities/index.ts";
import type { RunSettings } from "../config.ts";
import { defaultSettings, heartbeatThrottleMs, runWorkerFor, startTemporal } from "../testing/temporal.ts";
import { workflowsPath } from "../worker.ts";

// #305: the gate's G0 and G5. The run keeps the version of the Room's permissions it generated with, the post enters
// only with it, and the run generates again when it changed; against Temporal's development server, with a faked
// model and a faked Core.

type TestDeps = ReturnType<typeof makeTestDeps>;

/** The workflow that schedules the post through the gate as the run's workflow did before `postGatedReplyV2`. */
const beforeV2PostPath = fileURLToPath(new URL("../testing/before-v2-post.ts", import.meta.url));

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

/** Ada's Room with Atlas and a Collection, a run queued for her request, and what the run's request carries. */
async function queuedRun(deps: TestDeps) {
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada, "@Atlas when do we ship?");
  const { collectionId } = await collectionInRoom(deps, owner, roomId, {
    name: "Launch",
    source: { name: "Acme Notion", kind: "notion" },
    documents: [{ documentId: "page-launch-plan", title: "Launch plan", text: "We ship on Friday." }],
  });
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  const request: RunRequest = {
    runId: run.runId,
    roomId,
    agentId,
    workspaceId: owner.workspaceId,
    requestedBy: owner.userId,
    role: owner.role,
  };
  return { request, owner, requestSeq, collectionId };
}

/** The texts of the agents' messages in the Room, in the log's order. */
async function agentTexts(deps: TestDeps, owner: AuthContext, roomId: string): Promise<string[]> {
  const log = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  if (!log.ok) throw new Error(log.error.code);
  return log.value.events.flatMap((event) =>
    event.type === "message.posted" && event.author.type === "agent" ? [event.payload.text] : [],
  );
}

/**
 * Runs `request` on a worker with `runtime` until its workflow ends, and returns how it ended. `during` acts on the
 * Room meanwhile; `ended` resolves once the run's workflow is done, so it never waits for a generation that does not
 * come.
 */
async function runToEnd(
  deps: TestDeps,
  runtime: FakeAgentRuntime,
  request: RunRequest,
  during: (ended: Promise<unknown>) => Promise<void> = async () => undefined,
  settings: Partial<RunSettings> = {},
) {
  const worker = await runWorkerFor(env, runtime, { deps, settings });
  return worker.runUntil(async () => {
    await launcher.launch(request);
    // The queue only starts the run's workflow and ends (ADR-0034): from then on, the run's own is there to wait on.
    await env.client.workflow.getHandle(agentQueueWorkflowId(request.roomId, request.agentId)).result();
    const ended = env.client.workflow.getHandle(runWorkflowId(request.runId)).result();
    await during(ended);
    return ended;
  });
}

/** Resolves true once the `count`-th generation has started, false if the run ended before it. */
const generationStarted = (runtime: FakeAgentRuntime, count: number, ended: Promise<unknown>) =>
  Promise.race([runtime.callStarted(count).then(() => true), ended.then(() => false)]);

// fails if: the post compares no version, so the reply generated with the Collection is posted after it left the Room
it("unlinking a Collection between the generation and the post does not post the old reply, and the redone one is posted", async () => {
  const deps = makeTestDeps();
  const { request, owner, collectionId } = await queuedRun(deps);
  const generated = Promise.withResolvers<void>();
  const runtime = new FakeAgentRuntime()
    .willReplyAfter(generated.promise, "We ship on Friday.")
    .willReply("I could not find it in the Room's Collections.");

  const end = await runToEnd(deps, runtime, request, async () => {
    await runtime.callStarted(1);
    const unlinked = await unlinkCollection(deps, owner, {
      roomId: request.roomId,
      eventId: randomUUID(),
      collectionId,
    });
    if (!unlinked.ok) throw new Error(unlinked.error.code);
    generated.resolve();
  });

  expect(end).toEqual({ outcome: "posted" });
  expect(await agentTexts(deps, owner, request.roomId)).toEqual(["I could not find it in the Room's Collections."]);
  expect(runtime.calls).toHaveLength(2);
});

// fails if: the run redoes the reply without end while the Room's permissions keep changing, posts the last one, or
// ends without the Room's line of a run that could not respond
it("three changes in a row use up the two redos: the run fails with permissions_changed and posts nothing", async () => {
  const deps = makeTestDeps();
  const { request, owner, collectionId } = await queuedRun(deps);
  const gates = [0, 1, 2].map(() => Promise.withResolvers<void>());
  const runtime = new FakeAgentRuntime();
  for (const gate of gates) runtime.willReplyAfter(gate.promise, "We ship on Friday.");
  const changes = [
    () => unlinkCollection(deps, owner, { roomId: request.roomId, eventId: randomUUID(), collectionId }),
    () => linkCollection(deps, owner, { roomId: request.roomId, eventId: randomUUID(), collectionId }),
    () => unlinkCollection(deps, owner, { roomId: request.roomId, eventId: randomUUID(), collectionId }),
  ];

  const end = await runToEnd(deps, runtime, request, async (ended) => {
    for (const [index, gate] of gates.entries()) {
      if (!(await generationStarted(runtime, index + 1, ended))) return;
      const changed = await changes[index]?.();
      if (!changed?.ok) throw new Error("the Room's permissions did not change");
      gate.resolve();
    }
  });

  expect(end).toEqual({ outcome: "permissions_changed" });
  expect(runtime.calls).toHaveLength(3);
  expect(await agentTexts(deps, owner, request.roomId)).toEqual([]);
  const lines = await listRunsNeedingAttention(deps, owner, { roomId: request.roomId });
  expect(lines.ok && lines.value.map(({ runId, status }) => ({ runId, status }))).toEqual([
    { runId: request.runId, status: "failed" },
  ]);
});

// fails if: a redone generation starts its steps from zero, so redos multiply the run's limits instead of sharing them
it("the steps of a generation that was redone keep counting for the run's limits", async () => {
  const deps = makeTestDeps();
  const { request, owner, collectionId } = await queuedRun(deps);
  const generated = Promise.withResolvers<void>();
  // One call to the model in the first generation and two in the second: three steps, past a limit of two.
  const runtime = new FakeAgentRuntime()
    .willReplyAfter(generated.promise, "We ship on Friday.")
    .willWork(2, "I could not find it in the Room's Collections.");

  const end = await runToEnd(
    deps,
    runtime,
    request,
    async () => {
      await runtime.callStarted(1);
      const unlinked = await unlinkCollection(deps, owner, {
        roomId: request.roomId,
        eventId: randomUUID(),
        collectionId,
      });
      if (!unlinked.ok) throw new Error(unlinked.error.code);
      generated.resolve();
    },
    { limits: { ...defaultSettings().limits, maxSteps: 2 } },
  );

  expect(end).toEqual({ outcome: "step_limit" });
  expect(await agentTexts(deps, owner, request.roomId)).toEqual([]);
});

// fails if: the workflow posts, or ends, a generation the Tool Gateway stopped because the Room's permissions changed,
// instead of generating it again
it("a change before a call to a tool redoes the generation, and the redone reply is posted", async () => {
  const deps = makeTestDeps();
  const { request, owner, collectionId } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime()
    .willCallTools(
      [
        {
          tool: "search_library",
          args: { query: "when do we ship" },
          before: async () => {
            const unlinked = await unlinkCollection(deps, owner, {
              roomId: request.roomId,
              eventId: randomUUID(),
              collectionId,
            });
            if (!unlinked.ok) throw new Error(unlinked.error.code);
          },
        },
      ],
      () => "We ship on Friday.",
    )
    .willReply("I could not find it in the Room's Collections.");

  const end = await runToEnd(deps, runtime, request);

  expect(end).toEqual({ outcome: "posted" });
  expect(await agentTexts(deps, owner, request.roomId)).toEqual(["I could not find it in the Room's Collections."]);
  expect(deps.libraryIndex.searches).toEqual([]);
});

/** The refs the search gave the model, in its order. */
const refsIn = (output: string) => [...output.matchAll(/ref="([^"]+)"/g)].map((match) => match[1]);

// fails if: the Output Checker (#302) scores a reply the gate kept out of the Room, or none, when the run was redone at
// the post: it must score the redone reply, the one that entered, once
it("a reply redone at the post is scored by the Output Checker once, as it entered the Room", async () => {
  const deps = makeTestDeps();
  const { request, owner, collectionId } = await queuedRun(deps);
  const relinked = async () => {
    const unlinked = await unlinkCollection(deps, owner, {
      roomId: request.roomId,
      eventId: randomUUID(),
      collectionId,
    });
    const linked = await linkCollection(deps, owner, { roomId: request.roomId, eventId: randomUUID(), collectionId });
    if (!unlinked.ok || !linked.ok) throw new Error("the Room's permissions did not change");
  };
  const runtime = new FakeAgentRuntime()
    .willCallTools(
      [{ tool: "search_library", args: { query: "when do we ship" }, after: relinked }],
      ([output = ""]) => `Old: Friday :cite[${refsIn(output)[0]}].`,
    )
    .willCallTool("search_library", { query: "when do we ship" }, (output) => `Friday :cite[${refsIn(output)[0]}].`);
  const checker = new FakeOutputChecker().willReturn({ verdict: "supported", score: 0.9 });
  const worker = await runWorkerFor(env, runtime, { deps, outputChecker: checker });

  const end = await worker.runUntil(async () => {
    await launcher.launch(request);
    await env.client.workflow.getHandle(agentQueueWorkflowId(request.roomId, request.agentId)).result();
    return env.client.workflow.getHandle(runWorkflowId(request.runId)).result();
  });

  expect(end).toEqual({ outcome: "posted" });
  expect(await agentTexts(deps, owner, request.roomId)).toEqual(["Friday :cite[1]."]);
  expect(checker.calls).toEqual([{ reply: "Friday :cite[1].", sources: ["We ship on Friday."] }]);
});

// fails if: the post takes the run's version of the Room's permissions, which a redone generation's G0 already moved,
// instead of the one its own text was generated with, so an attempt Temporal gave up on posts the old reply
it("an old attempt of the post, held past its timeout while the reply was redone, posts nothing when released", async () => {
  const deps = makeTestDeps();
  const { request, owner, collectionId } = await queuedRun(deps);
  const redone = Promise.withResolvers<void>();
  const runtime = new FakeAgentRuntime()
    .willReply("We ship on Friday.")
    .willReplyAfter(redone.promise, "I could not find it in the Room's Collections.");
  const activities = createActivities({ ...deps, agentRuntime: runtime }, defaultSettings());
  // The first attempt of the first post waits for the test, past the 30 seconds Temporal gives it; the others run.
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const oldAttempt = Promise.withResolvers<unknown>();
  let posts = 0;
  const worker = await Worker.create({
    connection: env.nativeConnection,
    namespace: env.namespace ?? "default",
    taskQueue: RUN_TASK_QUEUE,
    workflowsPath,
    activities: {
      ...activities,
      // #308: a run started now posts by `postGatedReplyV3`.
      postGatedReplyV3: async (...args: Parameters<typeof activities.postGatedReplyV3>) => {
        posts++;
        if (posts > 1) return activities.postGatedReplyV3(...args);
        held.resolve();
        await release.promise;
        const posted = activities.postGatedReplyV3(...args);
        posted.then(oldAttempt.resolve, oldAttempt.resolve);
        return posted;
      },
    },
  });

  const end = await worker.runUntil(async () => {
    await launcher.launch(request);
    await env.client.workflow.getHandle(agentQueueWorkflowId(request.roomId, request.agentId)).result();
    const ended = env.client.workflow.getHandle(runWorkflowId(request.runId)).result();
    await held.promise;
    const unlinked = await unlinkCollection(deps, owner, {
      roomId: request.roomId,
      eventId: randomUUID(),
      collectionId,
    });
    if (!unlinked.ok) throw new Error(unlinked.error.code);
    // The second attempt was refused and the reply is generated again: its G0 recorded the Room's new version.
    await runtime.callStarted(2);
    release.resolve();
    const old = await oldAttempt.promise;
    redone.resolve();
    return { old, end: await ended };
  });

  expect(end).toEqual({ old: { redo: "permissions_changed" }, end: { outcome: "posted" } });
  expect(await agentTexts(deps, owner, request.roomId)).toEqual(["I could not find it in the Room's Collections."]);
});

// fails if: a redone generation starts its cost from zero, so the redos multiply the run's cost limit
it("two generations of US$ 0.30 under a limit of US$ 0.50 end the run at its cost limit", async () => {
  const deps = makeTestDeps();
  const { request, owner, collectionId } = await queuedRun(deps);
  const generated = Promise.withResolvers<void>();
  const runtime = new FakeAgentRuntime()
    .willReplyAfter(generated.promise, "We ship on Friday.", { costUsd: 0.3 })
    .willReply("I could not find it in the Room's Collections.", { costUsd: 0.3 });

  const end = await runToEnd(
    deps,
    runtime,
    request,
    async () => {
      await runtime.callStarted(1);
      const unlinked = await unlinkCollection(deps, owner, {
        roomId: request.roomId,
        eventId: randomUUID(),
        collectionId,
      });
      if (!unlinked.ok) throw new Error(unlinked.error.code);
      generated.resolve();
    },
    { limits: { ...defaultSettings().limits, maxCostMicroUsd: 500_000 } },
  );

  expect(end).toEqual({ outcome: "cost_limit" });
  expect(runtime.calls).toHaveLength(2);
  expect(await agentTexts(deps, owner, request.roomId)).toEqual([]);
});

// fails if: the partial text of a cancelled run is posted with the run's version of the Room's permissions, which an
// attempt of G0 Temporal gave up on moved when it finished late, instead of the one its own generation began with
it("a cancelled run's partial text, generated before a Collection left the Room, is not posted", async () => {
  const deps = makeTestDeps();
  const { request, owner, collectionId } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime().willWriteUntilAborted("We ship on Friday.");
  const activities = createActivities({ ...deps, agentRuntime: runtime }, defaultSettings());
  // The first attempt of G0 waits for the test, past the 30 seconds Temporal gives it; the retry begins the generation.
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const oldAttempt = Promise.withResolvers<unknown>();
  let begins = 0;
  const worker = await Worker.create({
    connection: env.nativeConnection,
    namespace: env.namespace ?? "default",
    taskQueue: RUN_TASK_QUEUE,
    workflowsPath,
    // As the run worker: the cancellation reaches the model's turn at its next heartbeat.
    maxHeartbeatThrottleInterval: heartbeatThrottleMs(),
    activities: {
      ...activities,
      beginGeneration: async (...args: Parameters<typeof activities.beginGeneration>) => {
        begins++;
        if (begins > 1) return activities.beginGeneration(...args);
        held.resolve();
        await release.promise;
        const begun = activities.beginGeneration(...args);
        begun.then(oldAttempt.resolve, oldAttempt.resolve);
        return begun;
      },
    },
  });

  const result = await worker.runUntil(async () => {
    await launcher.launch(request);
    await env.client.workflow.getHandle(agentQueueWorkflowId(request.roomId, request.agentId)).result();
    const handle = env.client.workflow.getHandle(runWorkflowId(request.runId));
    await held.promise;
    // The retry of G0 recorded the Room's version, and the generation writes with it.
    await runtime.partialWritten();
    const unlinked = await unlinkCollection(deps, owner, {
      roomId: request.roomId,
      eventId: randomUUID(),
      collectionId,
    });
    if (!unlinked.ok) throw new Error(unlinked.error.code);
    // The old attempt records the Room's new version on the run, though no generation began with it.
    release.resolve();
    await oldAttempt.promise;
    await expect
      .poll(async () => (await handle.describe()).raw.pendingActivities?.[0]?.lastHeartbeatTime ?? null, {
        timeout: 10_000,
      })
      .not.toBeNull();
    await handle.cancel();
    return handle.result().catch((error: unknown) => error);
  });

  expect(result).toMatchObject({ cause: expect.any(CancelledFailure) });
  expect(await agentTexts(deps, owner, request.roomId)).toEqual([]);
});

// fails if: the worker reads the post of a workflow scheduled before `postGatedReplyV2` with the new arguments, so
// an activity scheduled before the deploy fails on the new worker instead of posting
it("a post through the gate scheduled with the arguments from before the generation's version still posts", async () => {
  const deps = makeTestDeps();
  const { request, owner } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime();
  const activities = createActivities({ ...deps, agentRuntime: runtime }, defaultSettings());
  await activities.markRunWorking(request);
  await activities.beginGeneration(request);
  const taskQueue = `before-v2-post-${randomUUID()}`;
  const worker = await Worker.create({
    connection: env.nativeConnection,
    namespace: env.namespace ?? "default",
    taskQueue,
    workflowsPath: beforeV2PostPath,
    activities,
  });

  const end = await worker.runUntil(
    env.client.workflow
      .execute("postGatedReplyBeforeV2", {
        taskQueue,
        workflowId: `before-v2-post-${request.runId}`,
        args: [request, "We ship on Friday.", [], 0],
      })
      .catch((error: unknown) => error),
  );

  expect(end).toEqual({ outcome: "posted" });
  expect(await agentTexts(deps, owner, request.roomId)).toEqual(["We ship on Friday."]);
});
