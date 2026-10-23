import { randomUUID } from "node:crypto";
import { agentQueueWorkflowId, type RunRequest, runWorkflowId } from "@agora/contracts";
import {
  type AuthContext,
  createTemporalRunLauncher,
  linkCollection,
  listRoomEvents,
  listRunsNeedingAttention,
  queueRuns,
  unlinkCollection,
} from "@agora/domain";
import { collectionInRoom, FakeAgentRuntime, makeTestDeps, roomWithAgent } from "@agora/domain/testing";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { RunSettings } from "../config.ts";
import { defaultSettings, runWorkerFor, startTemporal } from "../testing/temporal.ts";

// #305: the gate's G0 and G5. The run keeps the version of the Room's permissions it generated with, the post enters
// only with it, and the run generates again when it changed; against Temporal's development server, with a faked
// model and a faked Core.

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
