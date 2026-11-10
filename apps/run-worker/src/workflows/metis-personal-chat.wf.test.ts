import { randomUUID } from "node:crypto";
import { runWorkflowId } from "@agora/contracts";
import {
  createConversation,
  createTemporalRunLauncher,
  deleteConversation,
  followRoom,
  getWorkspaceRun,
  listRoomEvents,
  listWorkspaceRuns,
  postMessageAndRequestRuns,
  readPersonalRunReply,
  retryRun,
  stopRun,
  uploadAttachment,
} from "@agora/domain";
import { FakeAgentRuntime, makeTestDeps, ownerOfNewWorkspace, personIn, setCreationRule } from "@agora/domain/testing";
import { CancelledFailure } from "@temporalio/common";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { afterAll, beforeAll, expect, it } from "vitest";
import { decodedPayloads, runWorkerFor, startTemporal, untilStarted } from "../testing/temporal.ts";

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

// fails if: Metis cannot answer privately with Agora help and the request's files, or content enters Temporal/logs
it("Metis answers a personal product question with help and attachments, keeping content outside workflow history", async () => {
  const deps = makeTestDeps();
  const { auth: owner } = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@test.dev", name: "Ada" });
  // #996: a new workspace lets everyone create Skills, and Metis then offers propose_skill (#848); this answer is help.
  await setCreationRule(deps, owner, "skillCreation", "owners");
  const { auth: author } = await personIn(
    deps,
    owner.workspaceId,
    { subject: "bea", email: "bea@test.dev", name: "Bea" },
    "member",
  );
  const { auth: other } = await ownerOfNewWorkspace(deps, { subject: "cy", email: "cy@test.dev", name: "Cy" });
  const conversation = await createConversation(deps, author, {});
  if (!conversation.ok) throw new Error(conversation.error.code);
  const roomId = conversation.value.id;
  const file = await uploadAttachment(deps, author, {
    roomId,
    name: "zqprivate-plan.md",
    content: new Uint8Array([1]),
  });
  if (!file.ok) throw new Error(file.error.code);
  deps.messageAttachments.willRead(file.value.id, { kind: "text", text: "zqprivate-attachment", cut: false });
  await postMessageAndRequestRuns(deps, author, {
    roomId,
    eventId: randomUUID(),
    text: "zqprivate-question: How does knowledge work in Agora?",
    attachments: [file.value.id],
  });
  const request = deps.runLauncher.launched[0];
  if (!request) throw new Error("Metis was not called");
  const runtime = new FakeAgentRuntime().willCallTool(
    "read_agora_help",
    { page: "knowledge" },
    (page) => `zqprivate-answer: ${page}`,
  );
  const worker = await runWorkerFor(env, runtime, { deps });
  const followed = await followRoom(deps, author, { roomId, lastSeenSeq: 0 });
  if (!followed.ok) throw new Error(followed.error.code);
  const delivered = Promise.withResolvers<string>();
  followed.value.start({
    async deliver(_roomId, events) {
      for (const event of events)
        if (event.type === "message.posted" && event.author.type === "agent") delivered.resolve(event.payload.text);
    },
    async end() {
      delivered.reject(new Error("The private stream ended before the reply"));
    },
    fail(_roomId, error) {
      delivered.reject(error);
    },
  });
  let history: string;
  try {
    history = await worker.runUntil(async () => {
      await launcher.launch(request);
      await untilStarted(env, request.runId);
      const handle = env.client.workflow.getHandle(runWorkflowId(request.runId));
      await handle.result();
      expect(await delivered.promise).toContain("zqprivate-answer");
      return JSON.stringify(decodedPayloads(await handle.fetchHistory()));
    });
  } finally {
    await followed.value.stop();
  }
  const log = await listRoomEvents(deps, author, { roomId, limit: 50 });
  expect(
    log.ok &&
      log.value.events.flatMap((event) =>
        event.type === "message.posted" && event.author.type === "agent" ? [event.payload.text] : [],
      ),
  ).toEqual([expect.stringContaining("zqprivate-answer")]);
  expect(
    log.ok &&
      log.value.events
        .flatMap((event) =>
          event.type === "message.posted" && event.author.type === "agent" ? [event.payload.text] : [],
        )
        .join("\n"),
  ).toContain("Collections");
  for (const auth of [owner, other]) {
    expect(await getWorkspaceRun(deps, auth, { runId: request.runId })).toEqual({
      ok: false,
      error: { code: "run_not_found" },
    });
    const workspaceRuns = await listWorkspaceRuns(deps, auth, { limit: 50 });
    expect(workspaceRuns.ok && workspaceRuns.value.runs).toEqual([]);
    expect(workspaceRuns.ok && workspaceRuns.value.total.count).toBe(0);
    expect(await followRoom(deps, auth, { roomId })).toEqual({ ok: false, error: { code: "room_not_found" } });
  }
  expect(runtime.toolsOffered).toEqual([["recall_memory", "read_agora_help"]]);
  expect(runtime.calls[0]?.messages.join("\n")).toContain("zqprivate-attachment");
  expect(runtime.calls[0]?.systemPrompt).toContain("Agora help");
  expect(runtime.calls[0]?.systemPrompt).toContain("private conversation");
  expect(runtime.calls[0]?.systemPrompt).not.toContain("an agent in the Room");
  expect(runtime.calls[0]?.systemPrompt).toContain("read_agora_help");
  for (const auth of [owner, other])
    expect(await listRoomEvents(deps, auth, { roomId, limit: 50 })).toEqual({
      ok: false,
      error: { code: "room_not_found" },
    });
  for (const secret of ["zqprivate-question", "zqprivate-answer", "zqprivate-plan", "zqprivate-attachment"]) {
    expect(history).not.toContain(secret);
    expect(JSON.stringify(deps.logger.lines)).not.toContain(secret);
  }
});

// fails if: the run's end does not start the one run that answers the waiting messages, or their words enter history
it("the end of a personal run starts one run that answers what was written meanwhile, with ids only in history", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@test.dev", name: "Ada" });
  const conversation = await createConversation(deps, auth, {});
  if (!conversation.ok) throw new Error(conversation.error.code);
  const roomId = conversation.value.id;
  for (const text of ["zqwait-first", "zqwait-second", "zqwait-third"])
    await postMessageAndRequestRuns(deps, auth, { roomId, eventId: randomUUID(), text });
  expect(deps.runLauncher.launched).toHaveLength(1);
  const runtime = new FakeAgentRuntime().willReply("zqwait-answer-one").willReply("zqwait-answer-two");
  const worker = await runWorkerFor(env, runtime, { deps });
  const histories: string[] = [];
  const execute = async (request: (typeof deps.runLauncher.launched)[number]) => {
    await launcher.launch(request);
    await untilStarted(env, request.runId);
    const handle = env.client.workflow.getHandle(runWorkflowId(request.runId));
    const end = await handle.result();
    histories.push(JSON.stringify(decodedPayloads(await handle.fetchHistory())));
    return end;
  };
  const ends = await worker.runUntil(async () => {
    const first = deps.runLauncher.launched[0];
    if (!first) throw new Error("no run");
    const one = await execute(first);
    expect(deps.runLauncher.launched).toHaveLength(2);
    const second = deps.runLauncher.launched[1];
    if (!second) throw new Error("no next run");
    const two = await execute(second);
    return [one, two];
  });
  expect(ends).toEqual([{ outcome: "posted" }, { outcome: "posted" }]);
  expect(deps.runLauncher.launched).toHaveLength(2);
  expect(runtime.calls).toHaveLength(2);
  const asked = runtime.calls[1]?.messages.map((line) => line.replace(/^.*?\]: /, "").replace(/^.*?\]: /, ""));
  expect(asked).toEqual(["zqwait-first", "zqwait-answer-one", "zqwait-second", "zqwait-third"]);
  const log = await listRoomEvents(deps, auth, { roomId, limit: 50 });
  expect(
    log.ok &&
      log.value.events.flatMap((event) =>
        event.type === "message.posted" && event.author.type === "agent" ? [event.payload.text] : [],
      ),
  ).toEqual(["zqwait-answer-one", "zqwait-answer-two"]);
  expect(histories.join("\n")).not.toContain("zqwait-");
  expect(JSON.stringify(deps.logger.lines)).not.toContain("zqwait-");
});

// fails if: a failed personal run cannot be tried again exactly once, or the retry discloses the reply in history
it("Try again answers the same personal question once after a model failure", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@test.dev", name: "Ada" });
  const conversation = await createConversation(deps, auth, {});
  if (!conversation.ok) throw new Error(conversation.error.code);
  const roomId = conversation.value.id;
  await postMessageAndRequestRuns(deps, auth, { roomId, eventId: randomUUID(), text: "zqretry-question" });
  const failed = deps.runLauncher.launched[0];
  if (!failed) throw new Error("no run");
  const runtime = new FakeAgentRuntime().willFail(503, true).willReply("zqretry-answer");
  const worker = await runWorkerFor(env, runtime, { deps, settings: { modelMaxAttempts: 1 } });
  const histories: string[] = [];
  const execute = async (request: typeof failed) => {
    await launcher.launch(request);
    await untilStarted(env, request.runId);
    const handle = env.client.workflow.getHandle(runWorkflowId(request.runId));
    const end = await handle.result();
    histories.push(JSON.stringify(decodedPayloads(await handle.fetchHistory())));
    return end;
  };
  const ends = await worker.runUntil(async () => {
    const first = await execute(failed);
    const repeated = await retryRun(deps, auth, { roomId, runId: failed.runId });
    expect(repeated.ok).toBe(true);
    if (!repeated.ok) throw new Error(repeated.error.code);
    const next = deps.runLauncher.launched.find((request) => request.runId === repeated.value.runId);
    if (!next) throw new Error("no retry");
    const second = await execute(next);
    const again = await execute(next);
    return { first, second, again };
  });
  expect(ends).toEqual({
    first: { outcome: "model_unavailable" },
    second: { outcome: "posted" },
    again: { outcome: "posted" },
  });
  expect(runtime.calls).toHaveLength(2);
  const log = await listRoomEvents(deps, auth, { roomId, limit: 50 });
  expect(
    log.ok &&
      log.value.events.flatMap((event) =>
        event.type === "message.posted" && event.author.type === "agent" ? [event.payload.text] : [],
      ),
  ).toEqual(["zqretry-answer"]);
  expect(histories.join("\n")).not.toContain("zqretry-");
});

// fails if: Stop lets a working personal run post a partial reply, or another person can stop it
it("only the conversation owner stops Metis and no partial reply is posted", async () => {
  const deps = makeTestDeps();
  const { auth: owner } = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@test.dev", name: "Ada" });
  const { auth } = await personIn(
    deps,
    owner.workspaceId,
    { subject: "bea", email: "bea@test.dev", name: "Bea" },
    "member",
  );
  const { auth: other } = await ownerOfNewWorkspace(deps, { subject: "cy", email: "cy@test.dev", name: "Cy" });
  const conversation = await createConversation(deps, auth, {});
  if (!conversation.ok) throw new Error(conversation.error.code);
  const roomId = conversation.value.id;
  await postMessageAndRequestRuns(deps, auth, { roomId, eventId: randomUUID(), text: "zqstop-question" });
  const request = deps.runLauncher.launched[0];
  if (!request) throw new Error("no run");
  const runtime = new FakeAgentRuntime().willWriteUntilAborted("zqstop-private-partial");
  const worker = await runWorkerFor(env, runtime, { deps });
  const end = await worker.runUntil(async () => {
    await launcher.launch(request);
    await untilStarted(env, request.runId);
    await runtime.partialWritten();
    for (const actor of [owner, other])
      expect(await stopRun(deps, actor, { roomId, runId: request.runId, eventId: randomUUID() })).toEqual({
        ok: false,
        error: { code: "room_not_found" },
      });
    const stopped = await stopRun({ ...deps, runLauncher: launcher }, auth, {
      roomId,
      runId: request.runId,
      eventId: randomUUID(),
    });
    expect(stopped.ok).toBe(true);
    const handle = env.client.workflow.getHandle(runWorkflowId(request.runId));
    const outcome = await handle.result();
    const payloads = decodedPayloads(await handle.fetchHistory());
    expect(JSON.stringify(payloads)).not.toContain("zqstop-");
    const replyIds = payloads.flatMap((payload) =>
      payload !== null && typeof payload === "object" && "replyId" in payload && typeof payload.replyId === "string"
        ? [payload.replyId]
        : [],
    );
    expect(replyIds).toHaveLength(1);
    const [replyId] = replyIds;
    if (replyId === undefined) throw new Error("No private reply reference in the model activity result");
    expect(await readPersonalRunReply(deps, auth, { runId: request.runId, replyId })).toBe("");
    expect(JSON.stringify(deps.logger.lines)).not.toContain("zqstop-");
    return outcome;
  });
  expect(end).toEqual({ outcome: "stopped" });
  const log = await listRoomEvents(deps, auth, { roomId, limit: 50 });
  expect(
    log.ok && log.value.events.filter((event) => event.type === "message.posted" && event.author.type === "agent"),
  ).toEqual([]);
});

// fails if: deleting a conversation while Metis writes exposes the response in history or posts it afterwards
it("deleting the conversation during generation leaves no reply or private content in history", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@test.dev", name: "Ada" });
  const conversation = await createConversation(deps, auth, {});
  if (!conversation.ok) throw new Error(conversation.error.code);
  const roomId = conversation.value.id;
  await postMessageAndRequestRuns(deps, auth, { roomId, eventId: randomUUID(), text: "zqdeleted-question" });
  const request = deps.runLauncher.launched[0];
  if (!request) throw new Error("no run");
  const runtime = new FakeAgentRuntime().willCallTools(
    [
      {
        tool: "read_agora_help",
        args: {},
        after: async () => {
          expect((await deleteConversation(deps, auth, { conversationId: roomId })).ok).toBe(true);
        },
      },
    ],
    () => "zqdeleted-answer",
  );
  const worker = await runWorkerFor(env, runtime, { deps });
  await worker.runUntil(async () => {
    await launcher.launch(request);
    await untilStarted(env, request.runId);
    const handle = env.client.workflow.getHandle(runWorkflowId(request.runId));
    expect(await handle.result()).toEqual({ outcome: "requester_lost_access" });
    expect(JSON.stringify(decodedPayloads(await handle.fetchHistory()))).not.toContain("zqdeleted-");
  });
  expect(await listRoomEvents(deps, auth, { roomId, limit: 50 })).toEqual({
    ok: false,
    error: { code: "room_not_found" },
  });
});

// fails if: workflow cancellation loses the private partial reply or puts its text in Temporal's history
it("cancelling a personal workflow posts its buffered partial reply once without recording its content in history", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@test.dev", name: "Ada" });
  const conversation = await createConversation(deps, auth, {});
  if (!conversation.ok) throw new Error(conversation.error.code);
  const roomId = conversation.value.id;
  await postMessageAndRequestRuns(deps, auth, { roomId, eventId: randomUUID(), text: "zqcancel-question" });
  const request = deps.runLauncher.launched[0];
  if (!request) throw new Error("no run");
  const runtime = new FakeAgentRuntime().willWriteUntilAborted("zqcancel-private-partial");
  const worker = await runWorkerFor(env, runtime, { deps });
  await worker.runUntil(async () => {
    await launcher.launch(request);
    await untilStarted(env, request.runId);
    const handle = env.client.workflow.getHandle(runWorkflowId(request.runId));
    await runtime.partialWritten();
    await expect
      .poll(async () => (await handle.describe()).raw.pendingActivities?.[0]?.lastHeartbeatTime ?? null, {
        timeout: 10_000,
      })
      .not.toBeNull();
    await handle.cancel();
    expect(await handle.result().catch((error: unknown) => error)).toMatchObject({
      cause: expect.any(CancelledFailure),
    });
    const history = JSON.stringify(decodedPayloads(await handle.fetchHistory()));
    expect(history).not.toContain("zqcancel-");
  });
  const log = await listRoomEvents(deps, auth, { roomId, limit: 50 });
  expect(
    log.ok &&
      log.value.events.flatMap((event) =>
        event.type === "message.posted" && event.author.type === "agent" ? [event.payload.text] : [],
      ),
  ).toEqual(["zqcancel-private-partial\n\nMetis was stopped before finishing."]);
  expect(JSON.stringify(deps.logger.lines)).not.toContain("zqcancel-");
});
