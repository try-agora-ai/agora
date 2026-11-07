import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { startFakeLinearMcpServer } from "../../testing/fake-linear-mcp-server.ts";
import { holdingRoom, startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { roomWithAgent, roomWithAgents } from "../../testing/runs.ts";
import { askApproval, giveAtlasTools, linearTool, toolServerFor } from "../../testing/tools.ts";
import {
  addRoomAgent,
  archiveRoom,
  changeReaction,
  createConversation,
  createRoom,
  listReactions,
  listRoomEvents,
  listRooms,
  postMessage,
  removeRoomAgent,
} from "../rooms/index.ts";
import { beginGeneration } from "./begin-generation.ts";
import { changeRunState } from "./change-run-state.ts";
import { postRunReply } from "./post-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";
import { postMessageAndRequestRuns } from "./request-runs.ts";

// fails if: an emoji-only social reply becomes a message or a retried post duplicates the reaction
it("a mentioned agent closes socially with one reaction and a completed run", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(
    deps,
    { subject: "ada", email: "ada@acme.test", name: "Ada" },
    "@Atlas thanks!",
  );
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("No run");
  await changeRunState(deps, owner, { runId: run.runId, status: "working" });
  expect(await postRunReply(deps, owner, { runId: run.runId, text: "🙏" })).toEqual({
    ok: true,
    value: { outcome: "posted", resent: false },
  });
  expect(await postRunReply(deps, owner, { runId: run.runId, text: "🙏" })).toEqual({
    ok: true,
    value: { outcome: "posted", resent: true },
  });
  const log = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  if (!log.ok) throw new Error(log.error.code);
  expect(log.value.events.filter((event) => event.type === "message.posted")).toHaveLength(1);
  expect(log.value.events.filter((event) => event.type === "reaction.changed")).toMatchObject([
    { author: { type: "agent", id: agentId }, payload: { messageSeq: requestSeq, emoji: "🙏" } },
  ]);
  const reaction = log.value.events.find((event) => event.type === "reaction.changed");
  expect(deps.logger.lines).toContainEqual(
    expect.objectContaining({
      msg: "room event appended",
      eventId: reaction?.eventId,
      seq: reaction?.seq,
      type: "reaction.changed",
    }),
  );
  expect(
    log.value.events.filter((event) => event.type === "run.state_changed").map((event) => event.payload.status),
  ).toEqual(["queued", "working", "done"]);
  expect(await listReactions(deps, owner, { roomId, seqs: [requestSeq] })).toMatchObject({
    ok: true,
    value: { reactions: [{ messageSeq: requestSeq, agentId, emoji: "🙏" }] },
  });
  await changeReaction(deps, owner, { roomId, eventId: randomUUID(), messageSeq: requestSeq, emoji: "👍" });
  expect(await listReactions(deps, owner, { roomId, seqs: [requestSeq] })).toMatchObject({
    ok: true,
    value: {
      reactions: [
        { messageSeq: requestSeq, userId: owner.userId, emoji: "👍" },
        { messageSeq: requestSeq, agentId, emoji: "🙏" },
      ],
    },
  });
  expect(await listReactions(deps, owner, { roomId, seqs: [999] })).toMatchObject({
    ok: true,
    value: { reactions: [] },
  });
  expect(JSON.stringify(deps.logger.lines)).not.toContain("🙏");
});

// fails if: another workspace can publish a reaction using the run id
it("a foreign workspace cannot react or read the reaction", async () => {
  const deps = makeTestDeps();
  const first = await roomWithAgent(deps, { subject: "ada", email: "ada@acme.test", name: "Ada" }, "@Atlas thanks!");
  const other = await roomWithAgent(deps, { subject: "bea", email: "bea@other.test", name: "Bea" });
  const [run] = await queueRuns(deps, first.owner, {
    roomId: first.roomId,
    triggerSeq: first.requestSeq,
    agentIds: [first.agentId],
  });
  if (!run) throw new Error("No run");
  await changeRunState(deps, first.owner, { runId: run.runId, status: "working" });
  expect(await postRunReply(deps, other.owner, { runId: run.runId, text: "👍" })).toEqual({
    ok: false,
    error: { code: "run_not_found" },
  });
  expect(await listReactions(deps, other.owner, { roomId: first.roomId, seqs: [first.requestSeq] })).toEqual({
    ok: false,
    error: { code: "room_not_found" },
  });
  await removeRoomAgent(deps, first.owner, { roomId: first.roomId, eventId: randomUUID(), agentId: first.agentId });
  expect(await postRunReply(deps, first.owner, { runId: run.runId, text: "👍" })).toMatchObject({
    ok: true,
    value: { outcome: "agent_not_in_room" },
  });
  expect(await listReactions(deps, first.owner, { roomId: first.roomId, seqs: [first.requestSeq] })).toMatchObject({
    ok: true,
    value: { reactions: [] },
  });
});

// fails if: the agent replaces its own unanswered question with a reaction
it("a social reply after the agent's question remains a message", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, {
    subject: "ada",
    email: "ada@acme.test",
    name: "Ada",
  });
  const [first] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!first) throw new Error("No run");
  await changeRunState(deps, owner, { runId: first.runId, status: "working" });
  await postRunReply(deps, owner, { runId: first.runId, text: "Which day works?" });
  const message = await postMessage(deps, owner, { roomId, eventId: randomUUID(), text: "@Atlas thanks" });
  if (!message.ok) throw new Error(message.error.code);
  const [second] = await queueRuns(deps, owner, { roomId, triggerSeq: message.value.event.seq, agentIds: [agentId] });
  if (!second) throw new Error("No run");
  await changeRunState(deps, owner, { runId: second.runId, status: "working" });
  await postRunReply(deps, owner, { runId: second.runId, text: "👍" });
  const events = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  if (!events.ok) throw new Error(events.error.code);
  expect(events.value.events.filter((event) => event.type === "reaction.changed")).toEqual([]);
  expect(
    events.value.events.filter((event) => event.type === "message.posted").map((event) => event.payload.text),
  ).toEqual(["@Atlas sum it up", "Which day works?", "@Atlas thanks", "👍"]);
});

// fails if: a cancelled reply or an emoji outside the agent palette is turned into a reaction
it.each([
  ["✅", false],
  ["👎", false],
  ["👍 thanks", false],
  ["🙏", true],
])("%s (cancelled %s) remains text", async (text, cancelled) => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(
    deps,
    { subject: "ada", email: "ada@acme.test", name: "Ada" },
    "@Atlas thanks!",
  );
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("No run");
  await changeRunState(deps, owner, { runId: run.runId, status: "working" });
  await postRunReply(deps, owner, { runId: run.runId, text, cancelled });
  const events = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  if (!events.ok) throw new Error(events.error.code);
  expect(events.value.events.filter((event) => event.type === "reaction.changed")).toEqual([]);
  const reply = events.value.events.filter((event) => event.type === "message.posted").at(-1);
  expect(reply?.payload.text).toContain(text);
});

// fails if: the same social response in a personal conversation creates an empty answer or leaves work unfinished
it("a personal conversation ends with a reaction and accepts the next message", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@test.dev", name: "Ada" });
  const conversation = await createConversation(deps, auth, {});
  if (!conversation.ok) throw new Error(conversation.error.code);
  const roomId = conversation.value.id;
  await postMessageAndRequestRuns(deps, auth, { roomId, eventId: randomUUID(), text: "Thanks!" });
  const request = deps.runLauncher.launched.at(-1);
  if (!request) throw new Error("No run");
  await changeRunState(deps, auth, { runId: request.runId, status: "working" });
  await postMessageAndRequestRuns(deps, auth, { roomId, eventId: randomUUID(), text: "Another thanks!" });
  expect(deps.runLauncher.launched).toHaveLength(1);
  await postRunReply(deps, auth, { runId: request.runId, text: "👋" });
  const log = await listRoomEvents(deps, auth, { roomId, limit: 50 });
  if (!log.ok) throw new Error(log.error.code);
  expect(
    log.value.events.filter((event) => event.type === "message.posted").map((event) => event.payload.text),
  ).toEqual(["Thanks!", "Another thanks!"]);
  expect(log.value.events.filter((event) => event.type === "reaction.changed")).toMatchObject([
    { payload: { emoji: "👋" } },
  ]);
  expect(deps.runLauncher.launched).toHaveLength(2);
});

// fails if: a different run's pending approval is silently closed with a reaction
it("pending approval keeps a social response as text", async () => {
  const linear = await startFakeLinearMcpServer("test-token");
  try {
    const deps = makeTestDeps({ toolServer: toolServerFor(linear) });
    const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, {
      subject: "ada",
      email: "ada@acme.test",
      name: "Ada",
    });
    const toolId = await linearTool(deps, owner, linear, { token: "test-token" });
    await giveAtlasTools(deps, owner, agentId, [toolId]);
    await askApproval(deps, owner, {
      roomId,
      agentId,
      triggerSeq: requestSeq,
      toolId,
      args: { title: "Task", team: "ENG" },
    });
    const message = await postMessage(deps, owner, { roomId, eventId: randomUUID(), text: "@Atlas thanks!" });
    if (!message.ok) throw new Error(message.error.code);
    const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: message.value.event.seq, agentIds: [agentId] });
    if (!run) throw new Error("No run");
    await changeRunState(deps, owner, { runId: run.runId, status: "working" });
    await postRunReply(deps, owner, { runId: run.runId, text: "🎉" });
    const events = await listRoomEvents(deps, owner, { roomId, limit: 50 });
    if (!events.ok) throw new Error(events.error.code);
    expect(events.value.events.filter((event) => event.type === "reaction.changed")).toEqual([]);
    expect(events.value.events.filter((event) => event.type === "message.posted").at(-1)?.payload.text).toBe("🎉");
  } finally {
    await linear.close();
  }
});

// fails if: a reaction skips the permissions gate or enters a Room archived while it was generated
it("the gate and archive prevent a reaction from being published", async () => {
  const deps = makeTestDeps();
  const { owner, agentId } = await roomWithAgent(deps, { subject: "ada", email: "ada@acme.test", name: "Ada" });
  const room = await createRoom(deps, owner, { name: "Social" });
  if (!room.ok) throw new Error(room.error.code);
  const roomId = room.value.id;
  await addRoomAgent(deps, owner, { roomId, eventId: randomUUID(), agentId });
  const request = await postMessage(deps, owner, { roomId, eventId: randomUUID(), text: "@Atlas thanks!" });
  if (!request.ok) throw new Error(request.error.code);
  const requestSeq = request.value.event.seq;
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("No run");
  await changeRunState(deps, owner, { runId: run.runId, status: "working" });
  const generation = await beginGeneration(deps, owner, { runId: run.runId });
  if (!generation.ok) throw new Error(generation.error.code);
  expect(
    await postRunReply(deps, owner, {
      runId: run.runId,
      text: "👍",
      permissionsVersion: generation.value.permissionsVersion + 1,
    }),
  ).toEqual({ ok: false, error: { code: "permissions_changed" } });
  expect((await archiveRoom(deps, owner, { roomId, eventId: randomUUID() })).ok).toBe(true);
  expect(await postRunReply(deps, owner, { runId: run.runId, text: "👍" })).toMatchObject({
    ok: true,
    value: { outcome: "nothing_posted" },
  });
  const events = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  if (!events.ok) throw new Error(events.error.code);
  expect(events.value.events.filter((event) => event.type === "reaction.changed")).toEqual([]);
});

// fails if: concurrent completion publishes twice or raises a mention notification for a reaction
it("concurrent reaction posts publish once without marking a mention", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(
    deps,
    { subject: "ada", email: "ada@acme.test", name: "Ada" },
    "@Atlas thanks!",
  );
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("No run");
  await changeRunState(deps, owner, { runId: run.runId, status: "working" });
  const results = await Promise.all(
    Array.from({ length: 5 }, () => postRunReply(deps, owner, { runId: run.runId, text: "👍" })),
  );
  expect(results.filter((result) => result.ok && !result.value.resent)).toHaveLength(1);
  expect(results.every((result) => result.ok && result.value.outcome === "posted")).toBe(true);
  const events = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  if (!events.ok) throw new Error(events.error.code);
  expect(events.value.events.filter((event) => event.type === "reaction.changed")).toHaveLength(1);
  expect((await listRooms(deps, owner)).filter((room) => room.mentioned)).toEqual([]);
});

// fails if: a reaction sends a mention notice, or suppressing it also suppresses ordinary reply notices
it.each([
  ["🙏", 0],
  ["A normal reply.", 1],
] as const)("%s publishes %s mention notices", async (text, count) => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(
    deps,
    { subject: "ada", email: "ada@acme.test", name: "Ada" },
    "@Atlas thanks!",
  );
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("No run");
  await changeRunState(deps, owner, { runId: run.runId, status: "working" });
  const channel = `person:${owner.userId}`;
  const messages: string[] = [];
  const barrier = Promise.withResolvers<void>();
  const stop = await deps.redis.subscribe(channel, (message) => {
    if (message === "proof barrier") barrier.resolve();
    else messages.push(message);
  });
  try {
    await postRunReply(deps, owner, { runId: run.runId, text });
    await deps.redis.publish(channel, "proof barrier");
    await barrier.promise;
    expect(messages.filter((message) => message.includes('"seq":'))).toHaveLength(count);
  } finally {
    await stop();
  }
});

// fails if: stale completions with different decisions conflict after the first completion already committed
it("a concurrent textual completion respects the reaction committed first", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(
    deps,
    { subject: "ada", email: "ada@acme.test", name: "Ada" },
    "@Atlas thanks!",
  );
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("No run");
  await changeRunState(deps, owner, { runId: run.runId, status: "working" });
  const race = await holdingRoom(roomId, async () => {
    const first = await startAndWait(1, () => postRunReply(deps, owner, { runId: run.runId, text: "🙏" }));
    const late = await startAndWait(2, () => postRunReply(deps, owner, { runId: run.runId, text: "A late answer" }));
    return [first.pending, late.pending];
  });
  expect(await Promise.all(race)).toEqual([
    { ok: true, value: { outcome: "posted", resent: false } },
    { ok: true, value: { outcome: "posted", resent: true } },
  ]);
});

// fails if: a completion that lost to a failure still publishes its reaction
it("a failure committed before a stale reaction prevents the reaction", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(
    deps,
    { subject: "ada", email: "ada@acme.test", name: "Ada" },
    "@Atlas thanks!",
  );
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("No run");
  await changeRunState(deps, owner, { runId: run.runId, status: "working" });
  const race = await holdingRoom(roomId, async () => {
    const first = await startAndWait(1, () =>
      changeRunState(deps, owner, { runId: run.runId, status: "failed", outcome: "model_unavailable" }),
    );
    const late = await startAndWait(2, () => postRunReply(deps, owner, { runId: run.runId, text: "🙏" }));
    return { first: first.pending, late: late.pending };
  });
  await race.first;
  expect(await race.late).toEqual({ ok: true, value: { outcome: "model_unavailable", resent: true } });
  const events = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  if (!events.ok) throw new Error(events.error.code);
  expect(events.value.events.filter((event) => event.type === "reaction.changed")).toEqual([]);
});

// fails if: whitespace, a person's question or another agent's question prevents social closure after our own statement
it("the last statement of this agent allows closure despite other questions", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentIds, requestSeq } = await roomWithAgents(
    deps,
    { subject: "ada", email: "ada@acme.test", name: "Ada" },
    ["Atlas", "Boreas"],
  );
  for (const [index, agentId] of agentIds.entries()) {
    const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
    if (!run) throw new Error("No run");
    await changeRunState(deps, owner, { runId: run.runId, status: "working" });
    await postRunReply(deps, owner, { runId: run.runId, text: index === 0 ? "All set." : "Which day?" });
  }
  await postMessage(deps, owner, { roomId, eventId: randomUUID(), text: "A different question?" });
  const message = await postMessage(deps, owner, { roomId, eventId: randomUUID(), text: "@Atlas thanks!" });
  if (!message.ok) throw new Error(message.error.code);
  const [agentId] = agentIds;
  if (!agentId) throw new Error("No agent");
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: message.value.event.seq, agentIds: [agentId] });
  if (!run) throw new Error("No run");
  await changeRunState(deps, owner, { runId: run.runId, status: "working" });
  await postRunReply(deps, owner, { runId: run.runId, text: "  👍 \n" });
  const events = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  if (!events.ok) throw new Error(events.error.code);
  expect(events.value.events.filter((event) => event.type === "reaction.changed")).toMatchObject([
    { author: { type: "agent", id: agentId }, payload: { messageSeq: message.value.event.seq, emoji: "👍" } },
  ]);
});

// fails if: the pending message's older sequence hides the question posted by the previous personal run
it("a question posted after a pending personal message still prevents its reaction", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@test.dev", name: "Ada" });
  const conversation = await createConversation(deps, auth, {});
  if (!conversation.ok) throw new Error(conversation.error.code);
  const roomId = conversation.value.id;
  await postMessageAndRequestRuns(deps, auth, { roomId, eventId: randomUUID(), text: "Plan a date" });
  const first = deps.runLauncher.launched.at(-1);
  if (!first) throw new Error("No run");
  await changeRunState(deps, auth, { runId: first.runId, status: "working" });
  await postMessageAndRequestRuns(deps, auth, { roomId, eventId: randomUUID(), text: "Thanks!" });
  await postRunReply(deps, auth, { runId: first.runId, text: "Which day works?" });
  const next = deps.runLauncher.launched.at(-1);
  if (!next || next.runId === first.runId) throw new Error("No next run");
  await changeRunState(deps, auth, { runId: next.runId, status: "working" });
  await postRunReply(deps, auth, { runId: next.runId, text: "🙏" });
  const events = await listRoomEvents(deps, auth, { roomId, limit: 50 });
  if (!events.ok) throw new Error(events.error.code);
  expect(events.value.events.filter((event) => event.type === "reaction.changed")).toEqual([]);
  expect(events.value.events.filter((event) => event.type === "message.posted").at(-1)?.payload.text).toBe("🙏");
});
