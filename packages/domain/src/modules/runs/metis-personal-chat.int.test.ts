import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeModelProvider } from "../../testing/fakes/model-provider.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { ATLAS, roomWithAgent } from "../../testing/runs.ts";
import {
  archiveAgent,
  createAgent,
  editAgent,
  findAgentRecord,
  getAgent,
  listAgents,
  restoreAgent,
} from "../agents/index.ts";
import { requestAgentAccess } from "../library/index.ts";
import {
  addRoomAgent,
  createConversation,
  getRoom,
  listAgentRooms,
  listRoomEvents,
  listRooms,
  postMessage,
} from "../rooms/index.ts";
import { changeRunState } from "./change-run-state.ts";
import { endRunWithoutReply } from "./end-run-without-reply.ts";
import { listReplyRuns } from "./list-reply-runs.ts";
import { listRunsNeedingAttention } from "./list-runs-needing-attention.ts";
import { postRunReply } from "./post-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";
import { postMessageAndRequestRuns } from "./request-runs.ts";
import { retryRun } from "./retry-run.ts";
import { buildRunContext } from "./run-context.ts";

// fails if: a personal message without a mention does not queue Metis privately for its author
it("a personal message calls Metis once for its owner, outside every workspace catalog", async () => {
  const deps = makeTestDeps();
  const { auth: owner } = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@test.dev", name: "Ada" });
  const { auth: person } = await personIn(
    deps,
    owner.workspaceId,
    { subject: "bea", email: "bea@test.dev", name: "Bea" },
    "member",
  );
  const { auth: stranger } = await ownerOfNewWorkspace(deps, { subject: "cy", email: "cy@test.dev", name: "Cy" });
  const conversation = await createConversation(deps, person, {});
  if (!conversation.ok) throw new Error(conversation.error.code);
  const roomId = conversation.value.id;
  const eventId = randomUUID();
  expect((await postMessageAndRequestRuns(deps, person, { roomId, eventId, text: "How do I use Agora?" })).ok).toBe(
    true,
  );
  expect(deps.runLauncher.launched).toHaveLength(1);
  expect(deps.runLauncher.launched[0]).toMatchObject({
    roomId,
    requestedBy: person.userId,
    workspaceId: person.workspaceId,
  });
  await postMessageAndRequestRuns(deps, person, { roomId, eventId, text: "How do I use Agora?" });
  const log = await listRoomEvents(deps, person, { roomId, limit: 50 });
  expect(log.ok && log.value.events.filter((event) => event.type === "run.state_changed")).toHaveLength(1);
  for (const auth of [owner, stranger]) {
    expect(await listRoomEvents(deps, auth, { roomId, limit: 50 })).toEqual({
      ok: false,
      error: { code: "room_not_found" },
    });
    expect(await postMessageAndRequestRuns(deps, auth, { roomId, eventId: randomUUID(), text: "Intrude" })).toEqual({
      ok: false,
      error: { code: "room_not_found" },
    });
  }
  for (const auth of [owner, person, stranger]) expect((await listAgents(deps, auth)).agents).toEqual([]);
});

// fails if: knowing Metis's id exposes a catalog detail or lets an Owner add, edit or archive it
it("Metis is unavailable through catalog and Room management, even to the Owner", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@test.dev", name: "Ada" });
  const { auth: other } = await ownerOfNewWorkspace(deps, { subject: "cy", email: "cy@test.dev", name: "Cy" });
  const conversation = await createConversation(deps, auth, {});
  if (!conversation.ok) throw new Error(conversation.error.code);
  await postMessageAndRequestRuns(deps, auth, { roomId: conversation.value.id, eventId: randomUUID(), text: "Hello" });
  const agentId = deps.runLauncher.launched[0]?.agentId ?? "";
  expect(await findAgentRecord(deps.db, auth, agentId)).toMatchObject({
    name: "Metis",
    current: { name: "Metis", description: "Your personal assistant in Agora." },
  });
  const [room] = await listRooms(deps, auth);
  if (!room) throw new Error("no Room");
  for (const actor of [auth, other]) {
    expect(await getAgent(deps, actor, agentId)).toEqual({ ok: false, error: { code: "agent_not_found" } });
    expect(await listAgentRooms(deps, actor, agentId)).toEqual({ ok: false, error: { code: "agent_not_found" } });
    expect(await editAgent(deps, actor, agentId, ATLAS)).toEqual({ ok: false, error: { code: "agent_not_found" } });
    expect(await archiveAgent(deps, actor, agentId)).toEqual({ ok: false, error: { code: "agent_not_found" } });
    expect(await restoreAgent(deps, actor, agentId, {})).toEqual({ ok: false, error: { code: "agent_not_found" } });
  }
  expect(await addRoomAgent(deps, auth, { roomId: room.id, eventId: randomUUID(), agentId })).toEqual({
    ok: false,
    error: { code: "agent_not_found" },
  });
  const detail = await getRoom(deps, auth, room.id);
  expect(detail.ok && detail.value.agents).toEqual([]);
});

// fails if: simultaneous personal conversations create multiple Metis identities or reuse one from another workspace
it("concurrent personal requests share exactly one Metis identity per workspace without reserving the catalog name", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@test.dev", name: "Ada" });
  const { auth: other } = await ownerOfNewWorkspace(deps, { subject: "cy", email: "cy@test.dev", name: "Cy" });
  for (const actor of [auth, other]) {
    const conversations = await Promise.all(Array.from({ length: 4 }, () => createConversation(deps, actor, {})));
    await Promise.all(
      conversations.map((conversation) => {
        if (!conversation.ok) throw new Error(conversation.error.code);
        return postMessageAndRequestRuns(deps, actor, {
          roomId: conversation.value.id,
          eventId: randomUUID(),
          text: "Hello",
        });
      }),
    );
  }
  const inFirst = deps.runLauncher.launched.filter((request) => request.workspaceId === auth.workspaceId);
  const inSecond = deps.runLauncher.launched.filter((request) => request.workspaceId === other.workspaceId);
  expect(inFirst).toHaveLength(4);
  expect(inSecond).toHaveLength(4);
  expect(new Set(inFirst.map((request) => request.agentId)).size).toBe(1);
  expect(new Set(inSecond.map((request) => request.agentId)).size).toBe(1);
  expect(inFirst[0]?.agentId).not.toBe(inSecond[0]?.agentId);
  const catalog = await createAgent(deps, auth, { ...ATLAS, name: "Metis" });
  expect(catalog.ok).toBe(true);
  expect((await listAgents(deps, auth)).agents.map((agent) => agent.name)).toEqual(["Metis"]);
});

// fails if: an empty model catalog persists a broken Metis or stores/queues the message
it("a personal question without a model fails clearly without storing a message or run", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@test.dev", name: "Ada" });
  const conversation = await createConversation(deps, auth, {});
  if (!conversation.ok) throw new Error(conversation.error.code);
  const available = deps.modelProviders;
  deps.modelProviders = [];
  expect(
    await postMessageAndRequestRuns(deps, auth, { roomId: conversation.value.id, eventId: randomUUID(), text: "Hi" }),
  ).toEqual({ ok: false, error: { code: "agent_assist_unavailable" } });
  expect(deps.runLauncher.launched).toEqual([]);
  const log = await listRoomEvents(deps, auth, { roomId: conversation.value.id, limit: 50 });
  expect(log.ok && log.value.events).toEqual([]);
  deps.modelProviders = available;
  expect(
    (
      await postMessageAndRequestRuns(deps, auth, {
        roomId: conversation.value.id,
        eventId: randomUUID(),
        text: "Hi again",
      })
    ).ok,
  ).toBe(true);
  const runId = deps.runLauncher.launched[0]?.runId ?? "";
  const context = await buildRunContext(deps, auth, { runId, contextTokens: 1000 });
  expect(context.ok && context.value.model).toBe("test-small");
});

// fails if: a workspace's existing Metis keeps the model of its first request
it("each new personal run pins the current code configuration and the currently available model", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@test.dev", name: "Ada" });
  const conversation = await createConversation(deps, auth, {});
  if (!conversation.ok) throw new Error(conversation.error.code);
  const roomId = conversation.value.id;
  await postMessageAndRequestRuns(deps, auth, { roomId, eventId: randomUUID(), text: "First" });
  const first = deps.runLauncher.launched[0];
  if (!first) throw new Error("No first run");
  await changeRunState(deps, auth, { runId: first.runId, status: "working" });
  await postRunReply(deps, auth, { runId: first.runId, text: "First answer" });
  deps.modelProviders = [new FakeModelProvider([{ id: "test-large", name: "Large", provider: "fake" }])];
  await postMessageAndRequestRuns(deps, auth, { roomId, eventId: randomUUID(), text: "Second" });
  const next = deps.runLauncher.launched[1];
  if (!next) throw new Error("No next run");
  expect(next.agentId).toBe(first.agentId);
  const context = await buildRunContext(deps, auth, { runId: next.runId, contextTokens: 1000 });
  expect(context.ok && context.value.model).toBe("test-large");
  const original = await buildRunContext(deps, auth, { runId: first.runId, contextTokens: 1000 });
  expect(original.ok && original.value.model).toBe("test-small");
});

// fails if: queueing can put Metis in a shared Room or a catalog agent in a personal conversation
it("the run queue enforces the identity boundary before persisting a run", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@test.dev", name: "Ada" });
  const { auth: other } = await ownerOfNewWorkspace(deps, { subject: "cy", email: "cy@test.dev", name: "Cy" });
  const conversation = await createConversation(deps, auth, {});
  if (!conversation.ok) throw new Error(conversation.error.code);
  const roomId = conversation.value.id;
  await postMessageAndRequestRuns(deps, auth, { roomId, eventId: randomUUID(), text: "Hi" });
  const metisId = deps.runLauncher.launched[0]?.agentId ?? "";
  const catalog = await createAgent(deps, auth, ATLAS);
  if (!catalog.ok) throw new Error(catalog.error.code);
  const [shared] = await listRooms(deps, auth);
  if (!shared) throw new Error("No shared Room");
  const sharedMessage = await postMessage(deps, auth, {
    roomId: shared.id,
    eventId: randomUUID(),
    text: "A real Room question",
  });
  if (!sharedMessage.ok) throw new Error(sharedMessage.error.code);
  expect(
    await queueRuns(deps, auth, { roomId: shared.id, triggerSeq: sharedMessage.value.event.seq, agentIds: [metisId] }),
  ).toEqual([]);
  expect(await queueRuns(deps, auth, { roomId, triggerSeq: 1, agentIds: [catalog.value.id] })).toEqual([]);
  expect(await queueRuns(deps, other, { roomId, triggerSeq: 1, agentIds: [metisId] })).toEqual([]);
  expect(await restoreAgent(deps, auth, metisId, {})).toEqual({ ok: false, error: { code: "agent_not_found" } });
  expect(deps.logger.lines.filter((line) => line.msg === "agent created").map((line) => line.activeAgents)).toEqual([
    1,
  ]);
});

// fails if: personal run metadata offers catalog/Manage links which cannot open, or access requests expose Metis
it("Metis offers retry and dismiss without catalog or workspace-run links", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@test.dev", name: "Ada" });
  const { auth: other } = await ownerOfNewWorkspace(deps, { subject: "cy", email: "cy@test.dev", name: "Cy" });
  const conversation = await createConversation(deps, auth, {});
  if (!conversation.ok) throw new Error(conversation.error.code);
  const roomId = conversation.value.id;
  await postMessageAndRequestRuns(deps, auth, { roomId, eventId: randomUUID(), text: "Hi" });
  const request = deps.runLauncher.launched[0];
  if (!request) throw new Error("No run");
  await changeRunState(deps, auth, { runId: request.runId, status: "working" });
  await endRunWithoutReply(deps, auth, { runId: request.runId, outcome: "model_unavailable" });
  const attention = await listRunsNeedingAttention(deps, auth, { roomId });
  expect(attention.ok && attention.value).toEqual([
    expect.objectContaining({ canEditAgent: false, canSeeRun: false, canRetry: true, canDismiss: true }),
  ]);
  for (const actor of [auth, other])
    expect(await requestAgentAccess(deps, actor, { agentId: request.agentId, eventId: randomUUID() })).toEqual({
      ok: false,
      error: { code: "agent_not_found" },
    });
  const { auth: member } = await personIn(
    deps,
    auth.workspaceId,
    { subject: "bea", email: "bea@test.dev", name: "Bea" },
    "member",
  );
  for (const actor of [member, other])
    expect(await retryRun(deps, actor, { roomId, runId: request.runId })).toEqual({
      ok: false,
      error: { code: "room_not_found" },
    });
  deps.modelProviders = [];
  expect(await retryRun(deps, auth, { roomId, runId: request.runId })).toEqual({
    ok: false,
    error: { code: "agent_assist_unavailable" },
  });
  expect(deps.runLauncher.launched).toHaveLength(1);
  deps.modelProviders = [new FakeModelProvider([{ id: "test-large", name: "Large", provider: "fake" }])];
  const retried = await retryRun(deps, auth, { roomId, runId: request.runId });
  if (!retried.ok) throw new Error(retried.error.code);
  const retriedContext = await buildRunContext(deps, auth, { runId: retried.value.runId, contextTokens: 1000 });
  expect(retriedContext.ok && retriedContext.value.model).toBe("test-large");
  await changeRunState(deps, auth, { runId: retried.value.runId, status: "working" });
  expect((await postRunReply(deps, auth, { runId: retried.value.runId, text: "A personal answer." })).ok).toBe(true);
  const log = await listRoomEvents(deps, auth, { roomId, limit: 50 });
  if (!log.ok) throw new Error(log.error.code);
  const replySeqs = log.value.events.flatMap((event) =>
    event.type === "message.posted" && event.author.type === "agent" ? [event.seq] : [],
  );
  const replies = await listReplyRuns(deps, auth, { roomId, seqs: replySeqs });
  expect(replies.ok && replies.value.map((reply) => reply.canSeeRun)).toEqual([false]);
});

// fails if: resending a stored personal message cannot recover the initial Temporal launch failure
it("resending a personal question retries its lost launch without creating a second run", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@test.dev", name: "Ada" });
  const conversation = await createConversation(deps, auth, {});
  if (!conversation.ok) throw new Error(conversation.error.code);
  const input = { roomId: conversation.value.id, eventId: randomUUID(), text: "Hello" };
  deps.runLauncher.failNext(new Error("Temporal unavailable"));
  expect((await postMessageAndRequestRuns(deps, auth, input)).ok).toBe(true);
  expect(deps.runLauncher.launched).toEqual([]);
  expect(await postMessageAndRequestRuns(deps, auth, input)).toMatchObject({ ok: true, value: { resent: true } });
  expect(deps.runLauncher.launched).toHaveLength(1);
  const log = await listRoomEvents(deps, auth, { roomId: input.roomId, limit: 50 });
  expect(log.ok && log.value.events.filter((event) => event.type === "run.state_changed")).toHaveLength(1);
});

// fails if: the shared Room's retry starts depending on availability of Metis's model catalog
it("a Room retry keeps its catalog agent without discovering a Metis model", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, {
    subject: "ada",
    email: "ada@test.dev",
    name: "Ada",
  });
  const { auth: other } = await ownerOfNewWorkspace(deps, { subject: "cy", email: "cy@test.dev", name: "Cy" });
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("No run");
  await changeRunState(deps, owner, { runId: run.runId, status: "working" });
  await endRunWithoutReply(deps, owner, { runId: run.runId, outcome: "model_unavailable" });
  deps.modelProviders = [];
  expect(await retryRun(deps, other, { roomId, runId: run.runId })).toEqual({
    ok: false,
    error: { code: "room_not_found" },
  });
  expect(await retryRun(deps, owner, { roomId, runId: run.runId })).toMatchObject({
    ok: true,
    value: { retried: true },
  });
  expect(deps.runLauncher.launched.map((request) => request.agentId)).toEqual([agentId]);
});
