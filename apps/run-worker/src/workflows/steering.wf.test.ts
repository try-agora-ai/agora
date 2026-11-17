import { randomUUID } from "node:crypto";
import { type RunRequest, roomScheduleWorkflowId, runWorkflowId } from "@agora/contracts";
import {
  type AuthContext,
  createPiAgentRuntime,
  createTemporalRunLauncher,
  listRoomEvents,
  postMessageAndRequestRuns,
  queueRuns,
  type RoomEvent,
} from "@agora/domain";
import {
  FakeAgentRuntime,
  FakeOpenAiResponses,
  makeTestDeps,
  memberOfRoom,
  mentionOf,
  roomWithAgent,
} from "@agora/domain/testing";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { afterAll, beforeAll, expect, it } from "vitest";
import { runWorkerFor, startTemporal, untilStarted } from "../testing/temporal.ts";

// ADR-0122: a person's message to an agent at work goes into its run, which reads it at its next safe point, between
// two calls to the model, and the next call takes it into account; a run that ends before reading it queues a run for
// it. Against Temporal's development server, the real activities and a faked model.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const STEER = "@Atlas also check the Safari bug";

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

/** Ada's Room with Atlas, Bea an active member of it, and a run queued for Ada's request. */
async function queuedRun(deps: TestDeps, { model }: { model?: string } = {}) {
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(
    deps,
    ada,
    "@Atlas when do we ship?",
    model === undefined ? {} : { model },
  );
  const member = await memberOfRoom(deps, owner, roomId, bea);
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
  return { owner, member, request, requestSeq };
}

/** Bea's message to Atlas, through the Room Orchestrator as the route posts it, with the real launcher. */
async function steer(deps: TestDeps, member: AuthContext, request: RunRequest): Promise<number> {
  const posted = await postMessageAndRequestRuns({ ...deps, runLauncher: launcher }, member, {
    roomId: request.roomId,
    eventId: randomUUID(),
    text: STEER,
    ...mentionOf(STEER, request.agentId),
  });
  if (!posted.ok) throw new Error(posted.error.code);
  return posted.value.event.seq;
}

const eventsOf = async (deps: TestDeps, auth: AuthContext, roomId: string): Promise<RoomEvent[]> => {
  const log = await listRoomEvents(deps, auth, { roomId, limit: 100 });
  if (!log.ok) throw new Error(log.error.code);
  return log.value.events;
};

const agentReplies = (events: RoomEvent[]) =>
  events.flatMap((event) =>
    event.type === "message.posted" && event.author.type === "agent" ? [event.payload.text] : [],
  );

const queuedOn = (events: RoomEvent[]) =>
  events.flatMap((event) =>
    event.type === "run.state_changed" && event.payload.status === "queued" ? [event.payload.triggerSeq] : [],
  );

const ended = async (request: RunRequest) => {
  await env.client.workflow.getHandle(roomScheduleWorkflowId(request.roomId)).result();
  return env.client.workflow.getHandle(runWorkflowId(request.runId)).result();
};

// fails if: a message to an agent at work is not read at the run's next safe point, the next call to the model does
// not get it, a second run is queued for it, or the Room is not told the run read it
it("a message sent mid-run is read at the next step, reflected in the next model call, and the reply takes it in", async () => {
  const deps = makeTestDeps();
  const { owner, member, request, requestSeq } = await queuedRun(deps);
  const gate = Promise.withResolvers<void>();
  const runtime = new FakeAgentRuntime().willReadSteersAfter(gate.promise, (steers) =>
    steers.some((line) => line.includes("Safari")) ? "We ship Friday; the Safari bug is fixed." : "We ship Friday.",
  );
  const worker = await runWorkerFor(env, runtime, { deps });

  let steerSeq = 0;
  const end = await worker.runUntil(async () => {
    await launcher.launch(request);
    await untilStarted(env, request.runId);
    await runtime.modelCallsEnded(1);
    steerSeq = await steer(deps, member, request);
    gate.resolve();
    return ended(request);
  });

  expect(end).toEqual({ outcome: "posted" });
  expect(runtime.modelCalls).toBe(2);
  expect(runtime.steersRead).toHaveLength(1);
  expect(runtime.steersRead[0]?.[0]).toContain(`[Bea]: ${STEER}`);
  const events = await eventsOf(deps, owner, request.roomId);
  expect(agentReplies(events)).toEqual(["We ship Friday; the Safari bug is fixed."]);
  expect(queuedOn(events)).toEqual([requestSeq]);
  expect(events.flatMap((event) => (event.type === "run.messages_read" ? [event.payload] : []))).toEqual([
    { runId: request.runId, agentId: request.agentId, messageSeqs: [steerSeq] },
  ]);
});

// fails if: a message sent to a run that ends before its next step is lost, or answered by no run of its own
it("a message the run never read, as it ended first, gets a run of its own that reads it", async () => {
  const deps = makeTestDeps();
  const { owner, member, request, requestSeq } = await queuedRun(deps);
  const gate = Promise.withResolvers<void>();
  const runtime = new FakeAgentRuntime()
    .willReplyAfter(gate.promise, "We ship Friday.")
    .willReply("The Safari bug is fixed too.");
  const worker = await runWorkerFor(env, runtime, { deps });

  let steerSeq = 0;
  await worker.runUntil(async () => {
    await launcher.launch(request);
    await untilStarted(env, request.runId);
    await runtime.callStarted(1);
    steerSeq = await steer(deps, member, request);
    gate.resolve();
    await ended(request);
    // The end of the first run launched the run of the steer, asked by Bea, through the worker's launcher.
    const [fallback] = deps.runLauncher.launched;
    expect(fallback).toEqual(expect.objectContaining({ requestedBy: member.userId, agentId: request.agentId }));
    if (!fallback) throw new Error("no run was launched for the steer");
    await launcher.launch(fallback);
    await ended(fallback);
  });

  const events = await eventsOf(deps, owner, request.roomId);
  expect(agentReplies(events)).toEqual(["We ship Friday.", "The Safari bug is fixed too."]);
  expect(queuedOn(events)).toEqual([requestSeq, steerSeq]);
  expect(events.some((event) => event.type === "run.messages_read")).toBe(false);
  expect(runtime.calls[1]?.messages.at(-1)).toContain(`[Bea]: ${STEER}`);
});

// fails if: the text of the call a steer made go on is dropped, and the Room gets only what the model wrote after the
// steer: the reply asked for is lost (#1121)
it("a run steered after it wrote the reply posts that reply followed by what the steer added", async () => {
  const deps = makeTestDeps({
    modelProviders: [{ listModels: async () => [{ id: "gpt-4.1", name: "GPT-4.1", provider: "openai" }] }],
  });
  const { owner, member, request } = await queuedRun(deps, { model: "gpt-4.1" });
  // The people signed in; from here the worker's calls go to the fake OpenAI, which the fake sign-in fetch refuses.
  deps.oauth.restore();
  const openai = new FakeOpenAiResponses();
  const gate = Promise.withResolvers<void>();
  openai.willAnswer(
    {
      kind: "reply",
      text: "We ship Friday, after the release checklist.",
      usage: { input: 1, output: 1 },
      after: gate.promise,
    },
    { kind: "reply", text: "Security: the Safari bug is fixed too.", usage: { input: 1, output: 1 } },
  );
  const runtime = createPiAgentRuntime({ apiKey: "test-key", baseUrl: await openai.start() });
  const worker = await runWorkerFor(env, runtime, { deps });

  try {
    const end = await worker.runUntil(async () => {
      await launcher.launch(request);
      await untilStarted(env, request.runId);
      await openai.received(1);
      await steer(deps, member, request);
      gate.resolve();
      return ended(request);
    });

    expect(end).toEqual({ outcome: "posted" });
    expect(openai.requests).toHaveLength(2);
    expect(JSON.stringify(openai.requests[1]?.body)).toContain(`[Bea]: ${STEER}`);
    const events = await eventsOf(deps, owner, request.roomId);
    expect(agentReplies(events)).toEqual([
      "We ship Friday, after the release checklist.\n\nSecurity: the Safari bug is fixed too.",
    ]);
  } finally {
    await openai.stop();
  }
});
