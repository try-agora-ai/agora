import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { type RunRequest, roomScheduleWorkflowId, runWorkflowId } from "@agora/contracts";
import {
  type AuthContext,
  createCollection,
  createPiAgentRuntime,
  createTemporalRunLauncher,
  decideApproval,
  getWorkspaceRun,
  grantAccess,
  listRoomEvents,
  postMessage,
  queueRuns,
  type RoomEvent,
} from "@agora/domain";
import {
  collectionInRoom,
  FakeAgentRuntime,
  type FakeLinearMcpServer,
  FakeOpenAiResponses,
  giveAtlasTools,
  linearTool,
  makeTestDeps,
  memberOfRoom,
  mentionOf,
  roomAgentsForget,
  roomAgentsKnow,
  roomWithAgent,
  startFakeLinearMcpServer,
  testWorkerConnections,
  toolServerFor,
} from "@agora/domain/testing";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import type { RunSettings } from "../config.ts";
import { defaultSettings, runWorkerFor, startTemporal, untilStarted } from "../testing/temporal.ts";

// #386: a write of a Tool asks the Room for an approval, the run waits for it without holding the agent, and the
// operation runs once, as approved, against Temporal's development server, a faked model and the fake Linear.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const TOKEN = "lin_api_dedicated-account";
const ISSUE = { title: "Checkout fails on Safari", team: "ENG" };

let env: TestWorkflowEnvironment;
let launcher: ReturnType<typeof createTemporalRunLauncher>;
let linear: FakeLinearMcpServer | undefined;
const children: ChildProcess[] = [];
beforeAll(async () => {
  env = await startTemporal();
  launcher = createTemporalRunLauncher({ address: env.address, namespace: env.namespace ?? "default" });
});
afterEach(async () => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
  await linear?.close();
  linear = undefined;
});
afterAll(async () => {
  await launcher?.close();
  await env?.teardown();
});

/** #1113: the model the runs with pi's runtime use, offered by the fake OpenAI. */
const PI_MODEL = "gpt-4.1";

async function withLinear({ pi = false } = {}): Promise<{ deps: TestDeps; linear: FakeLinearMcpServer }> {
  linear = await startFakeLinearMcpServer(TOKEN);
  const deps = makeTestDeps({
    toolServer: toolServerFor(linear),
    ...(pi && {
      modelProviders: [{ listModels: async () => [{ id: PI_MODEL, name: "GPT-4.1", provider: "openai" }] }],
    }),
  });
  return { deps, linear };
}

/**
 * Ada's Room with Atlas given the Linear Tool, `create_issue` left "Needs approval", its audience the Collection
 * "Engineering" of the Room, Bea an active member of the Room, and a run for Ada's request.
 */
async function queuedRun(deps: TestDeps, server: FakeLinearMcpServer, { model }: { model?: string } = {}) {
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(
    deps,
    ada,
    "@Atlas file the Safari bug",
    model === undefined ? {} : { model },
  );
  // Linked before Bea is in the Room, so her lack of access to it is not the question here.
  const { collectionId } = await collectionInRoom(deps, owner, roomId, {
    name: "Engineering",
    source: { name: "Engineering wiki", kind: "notion" },
    documents: [],
  });
  const toolId = await linearTool(deps, owner, server, {
    token: TOKEN,
    read: ["list_issues", "get_issue"],
    audienceCollectionId: collectionId,
  });
  await giveAtlasTools(deps, owner, agentId, [toolId]);
  const member = await memberOfRoom(deps, owner, roomId, bea);
  const request = await queued(deps, owner, { roomId, agentId, triggerSeq: requestSeq });
  const unlink = () => roomAgentsForget(deps, owner, roomId, collectionId);
  return { request, owner, member, unlink };
}

async function queued(
  deps: TestDeps,
  owner: AuthContext,
  input: { roomId: string; agentId: string; triggerSeq: number },
): Promise<RunRequest> {
  const [run] = await queueRuns(deps, owner, { ...input, agentIds: [input.agentId] });
  if (!run) throw new Error("no run was queued");
  return {
    runId: run.runId,
    roomId: input.roomId,
    agentId: input.agentId,
    workspaceId: owner.workspaceId,
    requestedBy: owner.userId,
    role: owner.role,
  };
}

const eventsOf = async (deps: TestDeps, auth: AuthContext, roomId: string): Promise<RoomEvent[]> => {
  const log = await listRoomEvents(deps, auth, { roomId, limit: 100 });
  if (!log.ok) throw new Error(log.error.code);
  return log.value.events;
};

/** The Room's `approval.requested` number `nth` (from 1), once the run wrote it. */
async function requested(deps: TestDeps, auth: AuthContext, roomId: string, nth = 1) {
  let found: Extract<RoomEvent, { type: "approval.requested" }> | undefined;
  await expect
    .poll(
      async () => {
        found = (await eventsOf(deps, auth, roomId)).filter((event) => event.type === "approval.requested").at(nth - 1);
        return found !== undefined;
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  if (!found) throw new Error("no approval.requested");
  return found;
}

const decide = (
  deps: TestDeps,
  auth: AuthContext,
  asked: { payload: { approvalId: string } },
  roomId: string,
  decision: "approve" | "decline",
  reason?: string,
) =>
  // The real Temporal, for the decision to reach the run.
  decideApproval({ ...deps, runLauncher: launcher }, auth, {
    roomId,
    approvalId: asked.payload.approvalId,
    eventId: randomUUID(),
    decision,
    ...(reason !== undefined && { reason }),
  });

const ended = async (request: RunRequest) => {
  await env.client.workflow.getHandle(roomScheduleWorkflowId(request.roomId)).result();
  return env.client.workflow.getHandle(runWorkflowId(request.runId)).result();
};

const agentReplies = (events: RoomEvent[]) =>
  events.flatMap((event) =>
    event.type === "message.posted" && event.author.type === "agent" ? [event.payload.text] : [],
  );

const approvalTrail = (events: RoomEvent[]) =>
  events.flatMap((event) =>
    event.type === "action.finished"
      ? [`action.finished ${event.payload.status}`]
      : event.type.startsWith("approval.")
        ? [event.type]
        : [],
  );

// fails if: the write reaches the server before an approval, the Room's request misses an argument, the run does not
// wait awaiting_approval, or the approved operation is not called exactly once with the request's arguments before the
// reply is posted
it("approving runs the operation once, with the request's arguments, and the agent's reply is posted after it", async () => {
  const { deps, linear } = await withLinear();
  const { request, owner, member } = await queuedRun(deps, linear);
  const runtime = new FakeAgentRuntime()
    .willAskApproval("linear_acme__create_issue", ISSUE)
    .willResume((result) => (result.includes('"ENG-2"') ? "Filed ENG-2." : "It was not filed."));
  const worker = await runWorkerFor(env, runtime, { deps });

  const end = await worker.runUntil(async () => {
    await launcher.launch(request);
    const asked = await requested(deps, owner, request.roomId);
    expect(asked.author).toEqual({ type: "agent", id: request.agentId });
    expect(asked.payload).toMatchObject({ operation: "create_issue", toolName: "Linear", args: ISSUE });
    expect(linear.calls).toEqual([]);
    const waiting = await getWorkspaceRun(deps, owner, { runId: request.runId });
    expect(waiting.ok && waiting.value.run.status).toBe("awaiting_approval");

    expect((await decide(deps, member, asked, request.roomId, "approve")).ok).toBe(true);
    return ended(request);
  });

  expect(end).toEqual({ outcome: "posted" });
  expect(linear.calls).toEqual([{ operation: "create_issue", args: ISSUE }]);
  const events = await eventsOf(deps, owner, request.roomId);
  expect(agentReplies(events)).toEqual(["Filed ENG-2."]);
  expect(approvalTrail(events)).toEqual(["approval.requested", "approval.approved", "action.finished executed"]);
});

// fails if: the run's workflow, its history or the approval drops the deferred tools a paused reply loaded, so the
// reply that goes on cannot declare them again (#1403, ADR-0167)
it("the reply that goes on after an approval gets the paused transcript with the tools it had loaded", async () => {
  const { deps, linear } = await withLinear();
  const { request, owner, member } = await queuedRun(deps, linear);
  const runtime = new FakeAgentRuntime()
    .willAskApproval("linear_acme__create_issue", ISSUE, { loaded: ["linear_acme__get_issue"] })
    .willResume(() => "Filed ENG-2.");
  const worker = await runWorkerFor(env, runtime, { deps });

  const end = await worker.runUntil(async () => {
    await launcher.launch(request);
    const asked = await requested(deps, owner, request.roomId);
    expect((await decide(deps, member, asked, request.roomId, "approve")).ok).toBe(true);
    return ended(request);
  });

  expect(end).toEqual({ outcome: "posted" });
  expect(runtime.resumedFrom.map((transcript) => transcript.loaded)).toEqual([["linear_acme__get_issue"]]);
});

const DECLINED_WITHOUT_REASON =
  "Bea declined this action: it was not done. They gave no reason: do not ask for this action again in this reply. Say that it was not done.";

// fails if: a declined write reaches the server, or the agent does not hear who declined it and answers without it
// (P9), or a decline without a reason does not tell the agent not to ask again (#1113)
it("declining tells the agent who declined, nothing reaches the server, and the agent answers without the action", async () => {
  const { deps, linear } = await withLinear();
  const { request, owner, member } = await queuedRun(deps, linear);
  const runtime = new FakeAgentRuntime()
    .willAskApproval("linear_acme__create_issue", ISSUE)
    .willResume((result) => `Not filed: ${result}`);
  const worker = await runWorkerFor(env, runtime, { deps });

  const end = await worker.runUntil(async () => {
    await launcher.launch(request);
    const asked = await requested(deps, owner, request.roomId);
    expect((await decide(deps, member, asked, request.roomId, "decline")).ok).toBe(true);
    return ended(request);
  });

  expect(end).toEqual({ outcome: "posted" });
  expect(linear.calls).toEqual([]);
  expect(runtime.resumedWith).toEqual([DECLINED_WITHOUT_REASON]);
  const events = await eventsOf(deps, owner, request.roomId);
  expect(agentReplies(events)).toEqual([`Not filed: ${DECLINED_WITHOUT_REASON}`]);
  expect(approvalTrail(events)).toEqual(["approval.requested", "approval.declined"]);
});

/** #1113: the `tool_choice` of each request the fake model got, in order. */
const toolChoices = (openai: FakeOpenAiResponses) =>
  openai.requests.map(({ body }) =>
    typeof body === "object" && body !== null && "tool_choice" in body ? body.tool_choice : undefined,
  );

// fails if: after a decline with a reason, the model does not read the reason, or the run lets a model that only
// reports end the reply instead of requiring it to call a tool, so no corrected request reaches the Room; or the
// declined arguments reach the server (#1113)
it("declining with a reason forces the next step: a model that only reports asks again with the corrected argument", async () => {
  const { deps, linear } = await withLinear({ pi: true });
  const { request, owner, member } = await queuedRun(deps, linear, { model: PI_MODEL });
  // The people signed in; from here the worker's calls go to the fake OpenAI, which the fake sign-in fetch refuses.
  deps.oauth.restore();
  const corrected = { ...ISSUE, team: "OPS" };
  const openai = new FakeOpenAiResponses().willAnswer(
    { kind: "tool_call", name: "linear_acme__create_issue", args: ISSUE, usage: { input: 1, output: 1 } },
    // A model that, left free, only reports the decline.
    {
      kind: "reports_unless_forced",
      text: "Bea declined, so I did not file it.",
      forced: { name: "linear_acme__create_issue", args: corrected },
      usage: { input: 1, output: 1 },
    },
    { kind: "reply", text: "Filed ENG-2 for OPS.", usage: { input: 1, output: 1 } },
  );
  const runtime = createPiAgentRuntime({ apiKey: "test-key", baseUrl: await openai.start() });
  const worker = await runWorkerFor(env, runtime, { deps });

  try {
    const end = await worker.runUntil(async () => {
      await launcher.launch(request);
      const first = await requested(deps, owner, request.roomId);
      const declined = await decide(deps, member, first, request.roomId, "decline", "Use the team OPS instead of ENG");
      expect(declined.ok).toBe(true);
      const second = await requested(deps, owner, request.roomId, 2);
      expect(second.payload).toMatchObject({ runId: first.payload.runId, operation: "create_issue", args: corrected });
      expect(second.payload.approvalId).not.toBe(first.payload.approvalId);
      expect(linear.calls).toEqual([]);
      expect((await decide(deps, member, second, request.roomId, "approve")).ok).toBe(true);
      return ended(request);
    });

    expect(end).toEqual({ outcome: "posted" });
    // The first call that goes on names the declined Tool: the provider lets the model call only it (ADR-0136).
    expect(toolChoices(openai)).toEqual([
      undefined,
      { type: "function", name: "linear_acme__create_issue" },
      undefined,
    ]);
    // The model reads the reason as the person's words (ADR-0119).
    expect(JSON.stringify(openai.requests[1]?.body)).toContain(
      "Their reason, in their words: <decline_reason>Use the team OPS instead of ENG</decline_reason>",
    );
    expect(linear.calls).toEqual([{ operation: "create_issue", args: corrected }]);
    const events = await eventsOf(deps, owner, request.roomId);
    expect(agentReplies(events)).toEqual(["Filed ENG-2 for OPS."]);
    expect(approvalTrail(events)).toEqual([
      "approval.requested",
      "approval.declined",
      "approval.requested",
      "approval.approved",
      "action.finished executed",
    ]);
  } finally {
    await openai.stop();
  }
});

// fails if: a model that says it cannot follow the reason whenever it may is offered that way out before it tried the
// declined Tool with the change, so an actionable reason ends in a reply instead of a corrected request (#1113)
it("declining with a reason forces the same Tool first: a model that prefers saying why it cannot still asks again corrected", async () => {
  const { deps, linear } = await withLinear({ pi: true });
  const { request, owner, member } = await queuedRun(deps, linear, { model: PI_MODEL });
  deps.oauth.restore();
  const corrected = { ...ISSUE, team: "OPS" };
  const openai = new FakeOpenAiResponses().willAnswer(
    { kind: "tool_call", name: "linear_acme__create_issue", args: ISSUE, usage: { input: 1, output: 1 } },
    // What GPT-6 Luna did in the staging: given the choice, it only restates the decline.
    {
      kind: "prefers_cannot_follow",
      text: "Bea declined, so I did not file it.",
      forced: { name: "linear_acme__create_issue", args: corrected },
      why: { blocker: "You declined it.", reply: "You declined, so I will not ask again." },
      usage: { input: 1, output: 1 },
    },
    { kind: "reply", text: "Filed ENG-2 for OPS.", usage: { input: 1, output: 1 } },
  );
  const runtime = createPiAgentRuntime({ apiKey: "test-key", baseUrl: await openai.start() });
  const worker = await runWorkerFor(env, runtime, { deps });

  try {
    const end = await worker.runUntil(async () => {
      await launcher.launch(request);
      const first = await requested(deps, owner, request.roomId);
      const declined = await decide(deps, member, first, request.roomId, "decline", "Use the team OPS instead of ENG");
      expect(declined.ok).toBe(true);
      const second = await requested(deps, owner, request.roomId, 2);
      expect(second.payload).toMatchObject({ runId: first.payload.runId, operation: "create_issue", args: corrected });
      expect(linear.calls).toEqual([]);
      expect((await decide(deps, member, second, request.roomId, "approve")).ok).toBe(true);
      return ended(request);
    });

    expect(end).toEqual({ outcome: "posted" });
    expect(toolChoices(openai)).toEqual([
      undefined,
      { type: "function", name: "linear_acme__create_issue" },
      undefined,
    ]);
    expect(linear.calls).toEqual([{ operation: "create_issue", args: corrected }]);
    const events = await eventsOf(deps, owner, request.roomId);
    expect(agentReplies(events)).toEqual(["Filed ENG-2 for OPS."]);
    expect(approvalTrail(events)).toEqual([
      "approval.requested",
      "approval.declined",
      "approval.requested",
      "approval.approved",
      "action.finished executed",
    ]);
  } finally {
    await openai.stop();
  }
});

// fails if: a decline without a reason requires the model to call a tool, or a new request reaches the Room (#1113)
it("declining without a reason forces nothing: the model's report is the reply and no new request is made", async () => {
  const { deps, linear } = await withLinear({ pi: true });
  const { request, owner, member } = await queuedRun(deps, linear, { model: PI_MODEL });
  deps.oauth.restore();
  const openai = new FakeOpenAiResponses().willAnswer(
    { kind: "tool_call", name: "linear_acme__create_issue", args: ISSUE, usage: { input: 1, output: 1 } },
    {
      kind: "reports_unless_forced",
      text: "Bea declined, so I did not file it.",
      forced: { name: "linear_acme__create_issue", args: { ...ISSUE, team: "OPS" } },
      usage: { input: 1, output: 1 },
    },
  );
  const runtime = createPiAgentRuntime({ apiKey: "test-key", baseUrl: await openai.start() });
  const worker = await runWorkerFor(env, runtime, { deps });

  try {
    const end = await worker.runUntil(async () => {
      await launcher.launch(request);
      const asked = await requested(deps, owner, request.roomId);
      expect((await decide(deps, member, asked, request.roomId, "decline")).ok).toBe(true);
      return ended(request);
    });

    expect(end).toEqual({ outcome: "posted" });
    expect(toolChoices(openai)).toEqual([undefined, undefined]);
    expect(linear.calls).toEqual([]);
    const events = await eventsOf(deps, owner, request.roomId);
    expect(agentReplies(events)).toEqual(["Bea declined, so I did not file it."]);
    expect(approvalTrail(events)).toEqual(["approval.requested", "approval.declined"]);
  } finally {
    await openai.stop();
  }
});

// fails if: an approval nobody decides keeps the run waiting past its time, does not reach the Room as expired, the
// agent does not go on as if declined, or a decision after it is taken (P9)
it("with a short time, the request expires, the agent goes on without the action, and approving later is refused", async () => {
  const { deps, linear } = await withLinear();
  const { request, owner, member } = await queuedRun(deps, linear);
  const runtime = new FakeAgentRuntime()
    .willAskApproval("linear_acme__create_issue", ISSUE)
    .willResume((result) => `Not filed: ${result}`);
  const worker = await runWorkerFor(env, runtime, { deps, settings: { approvalTtlMs: 1_500 } });

  const end = await worker.runUntil(async () => {
    await launcher.launch(request);
    await requested(deps, owner, request.roomId);
    return ended(request);
  });

  expect(end).toEqual({ outcome: "posted" });
  expect(linear.calls).toEqual([]);
  expect(runtime.resumedWith).toEqual([
    "Nobody decided on this action in time, which counts as declined: it was not done.",
  ]);
  const events = await eventsOf(deps, owner, request.roomId);
  expect(approvalTrail(events)).toEqual(["approval.requested", "approval.expired"]);
  const asked = await requested(deps, owner, request.roomId);
  const late = await decide(deps, member, asked, request.roomId, "approve");
  expect(late.ok ? "ok" : late.error.code).toBe("approval_expired");
});

// fails if: a request generated with a version of the Room's permissions that moved before it was written enters the
// Room, or the run does not generate again (E11, ADR-0056)
it("a change of the Room's permissions before the request redoes the generation and writes no request", async () => {
  const { deps, linear } = await withLinear();
  const { request, owner, unlink } = await queuedRun(deps, linear);
  const runtime = new FakeAgentRuntime()
    .willAskApproval("linear_acme__create_issue", ISSUE, { after: unlink })
    .willReply("I can no longer file issues here.");
  const worker = await runWorkerFor(env, runtime, { deps });

  const end = await worker.runUntil(async () => {
    await launcher.launch(request);
    return ended(request);
  });

  expect(end).toEqual({ outcome: "posted" });
  const events = await eventsOf(deps, owner, request.roomId);
  expect(approvalTrail(events)).toEqual([]);
  expect(agentReplies(events)).toEqual(["I can no longer file issues here."]);
  expect(linear.calls).toEqual([]);
});

// fails if: the action runs after the Tool's audience was unlinked from the Room between the request and its
// execution, or the agent does not answer without it (E5)
it("unlinking the Tool's audience before the execution leaves the action not allowed, and the agent answers without it", async () => {
  const { deps, linear } = await withLinear();
  const { request, owner, member, unlink } = await queuedRun(deps, linear);
  // The Room's permissions moved: the generation starts over from the Room, not from the paused transcript.
  const runtime = new FakeAgentRuntime()
    .willAskApproval("linear_acme__create_issue", ISSUE)
    .willReply("The Linear Tool is no longer available here.");
  const worker = await runWorkerFor(env, runtime, { deps });

  const end = await worker.runUntil(async () => {
    await launcher.launch(request);
    const asked = await requested(deps, owner, request.roomId);
    await unlink();
    expect((await decide(deps, member, asked, request.roomId, "approve")).ok).toBe(true);
    return ended(request);
  });

  expect(end).toEqual({ outcome: "posted" });
  expect(linear.calls).toEqual([]);
  const events = await eventsOf(deps, owner, request.roomId);
  expect(approvalTrail(events)).toEqual(["approval.requested", "approval.approved", "action.finished not_allowed"]);
  expect(agentReplies(events)).toEqual(["The Linear Tool is no longer available here."]);
});

// fails if: a request the gate refused counts as a wait of the run, so the wait the redone generation opens waits for a
// place its schedule never gives back, and the run stays awaiting forever (the review's first round of #447)
it("a request the gate refused opens no wait: the next one gets its place back and the run ends", async () => {
  const { deps, linear } = await withLinear();
  const { request, owner, member } = await queuedRun(deps, linear);
  // A second Collection, which Bea may read: the Room's permissions move, the Tool still applies.
  const linkAnother = async () => {
    const dataSourceId = deps.libraryIndex.addDataSource(owner.workspaceId, { name: "Design wiki", kind: "notion" });
    const design = await createCollection(deps, owner, { name: "Design", items: [{ dataSourceId }] });
    if (!design.ok) throw new Error(design.error.code);
    const granted = await grantAccess(deps, owner, { collectionId: design.value.id, userId: member.userId });
    if (!granted.ok) throw new Error(granted.error.code);
    await roomAgentsKnow(deps, owner, request.roomId, design.value.id);
  };
  const runtime = new FakeAgentRuntime()
    .willAskApproval("linear_acme__create_issue", ISSUE, { after: linkAnother })
    .willAskApproval("linear_acme__create_issue", ISSUE)
    .willResume(() => "Filed it.");
  const worker = await runWorkerFor(env, runtime, { deps });

  await worker.runUntil(async () => {
    await launcher.launch(request);
    const asked = await requested(deps, owner, request.roomId);
    expect((await decide(deps, member, asked, request.roomId, "approve")).ok).toBe(true);
    await expect
      .poll(
        async () => {
          const run = await getWorkspaceRun(deps, owner, { runId: request.runId });
          return run.ok && run.value.run.status;
        },
        { timeout: 20_000, interval: 200 },
      )
      .toBe("done");
  });

  expect(linear.calls).toEqual([{ operation: "create_issue", args: ISSUE }]);
  expect(agentReplies(await eventsOf(deps, owner, request.roomId))).toEqual(["Filed it."]);
});

// fails if: a run waiting for an approval holds its agent in the Room, so another request to it waits for the decision
// (E6 of epic #4)
it("while the run waits, another request to the same agent in the Room starts and ends", async () => {
  const { deps, linear } = await withLinear();
  const { request, owner, member } = await queuedRun(deps, linear);
  const runtime = new FakeAgentRuntime()
    .willAskApproval("linear_acme__create_issue", ISSUE)
    .willReply("Friday.")
    .willResume(() => "Filed it.");
  const worker = await runWorkerFor(env, runtime, { deps });

  await worker.runUntil(async () => {
    await launcher.launch(request);
    const asked = await requested(deps, owner, request.roomId);
    const text = "@Atlas when do we ship?";
    const second = await postMessage(deps, owner, {
      roomId: request.roomId,
      eventId: randomUUID(),
      text,
      ...mentionOf(text, request.agentId),
    });
    if (!second.ok) throw new Error(second.error.code);
    const next = await queued(deps, owner, {
      roomId: request.roomId,
      agentId: request.agentId,
      triggerSeq: second.value.event.seq,
    });
    await launcher.launch(next);
    await untilStarted(env, next.runId);
    expect(await env.client.workflow.getHandle(runWorkflowId(next.runId)).result()).toEqual({ outcome: "posted" });
    expect(agentReplies(await eventsOf(deps, owner, request.roomId))).toEqual(["Friday."]);

    expect((await decide(deps, member, asked, request.roomId, "approve")).ok).toBe(true);
    return ended(request);
  });

  expect(agentReplies(await eventsOf(deps, owner, request.roomId))).toEqual(["Friday.", "Filed it."]);
});

// fails if: the wait for the decision counts in the run's total time, so a run that waited longer than it ends timeout
// (E9)
it("waiting for the decision longer than the run's total time does not end it in timeout", async () => {
  const { deps, linear } = await withLinear();
  const { request, owner, member } = await queuedRun(deps, linear);
  const runtime = new FakeAgentRuntime()
    .willAskApproval("linear_acme__create_issue", ISSUE)
    .willResume(() => "Filed it.");
  const worker = await runWorkerFor(env, runtime, { deps, settings: { maxDurationMs: 3_000 } });

  const end = await worker.runUntil(async () => {
    await launcher.launch(request);
    const asked = await requested(deps, owner, request.roomId);
    // Longer than the run's whole time, on the wall clock.
    await new Promise((resolve) => setTimeout(resolve, 4_000));
    expect((await decide(deps, member, asked, request.roomId, "approve")).ok).toBe(true);
    return ended(request);
  });

  expect(end).toEqual({ outcome: "posted" });
});

/** The worker of `doomed-action-worker.ts` in its own process; resolves with it and a wait for one of its lines. */
async function startDoomedActionWorker(settings: RunSettings, linearHost: string) {
  const script = fileURLToPath(new URL("../testing/doomed-action-worker.ts", import.meta.url));
  const input = {
    address: env.address,
    namespace: env.namespace ?? "default",
    ...testWorkerConnections(),
    settings,
    linearHost,
    token: TOKEN,
  };
  const child = spawn(process.execPath, [script, JSON.stringify(input)], { stdio: ["ignore", "pipe", "inherit"] });
  children.push(child);
  const seen = new Set<string>();
  const waiters = new Map<string, () => void>();
  createInterface({ input: child.stdout }).on("line", (line) => {
    seen.add(line);
    waiters.get(line)?.();
  });
  const said = (line: string) =>
    seen.has(line) ? Promise.resolve() : new Promise<void>((resolve) => waiters.set(line, resolve));
  await said("ready");
  return { child, said };
}

// fails if: a worker killed while it executes the approved write leaves the action unfinished, or another worker calls
// the operation again (P4, E5)
it("killing the worker during the execution leaves the action interrupted, and the operation is not called again", async () => {
  const { deps, linear } = await withLinear();
  const { request, owner, member } = await queuedRun(deps, linear);
  const settings = { ...defaultSettings(), heartbeatIntervalMs: 300, heartbeatTimeoutMs: 2_000 };
  const runtime = new FakeAgentRuntime()
    .willAskApproval("linear_acme__create_issue", ISSUE)
    .willResume((result) => `Interrupted: ${result}`);
  const first = await runWorkerFor(env, runtime, { deps, settings });
  const asked = await first.runUntil(async () => {
    await launcher.launch(request);
    return requested(deps, owner, request.roomId);
  });

  const doomed = await startDoomedActionWorker(settings, linear.host);
  expect((await decide(deps, member, asked, request.roomId, "approve")).ok).toBe(true);
  await doomed.said("called");
  doomed.child.kill("SIGKILL");
  await once(doomed.child, "exit");
  const second = await runWorkerFor(env, runtime, { deps, settings });
  const end = await second.runUntil(() => ended(request));

  expect(end).toEqual({ outcome: "posted" });
  expect(linear.calls).toEqual([{ operation: "create_issue", args: ISSUE }]);
  const events = await eventsOf(deps, owner, request.roomId);
  expect(approvalTrail(events)).toEqual(["approval.requested", "approval.approved", "action.finished interrupted"]);
  expect(runtime.resumedWith).toEqual([
    "This action was interrupted while it ran: it may or may not have been done, and it will not be tried again.",
  ]);
});
