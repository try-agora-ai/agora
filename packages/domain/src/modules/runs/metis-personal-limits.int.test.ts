import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { workingPersonalRun } from "../../testing/personal-run.ts";
import { ATLAS } from "../../testing/runs.ts";
import { createAgent, findAgentRecord } from "../agents/index.ts";
import { METIS_PLATFORM_SKILLS } from "../metis/index.ts";
import {
  addRoomAgent,
  archiveRoom,
  createConversation,
  createRoom,
  listRoomEvents,
  listRooms,
  postMessage,
} from "../rooms/index.ts";
import { changeRunState } from "./change-run-state.ts";
import { queueRuns } from "./queue-runs.ts";
import { postMessageAndRequestRuns } from "./request-runs.ts";
import { type RunToolsInput, runTools } from "./tool-gateway.ts";

// fails if: queueing bypasses a person's Room membership, archived state, or workspace/identity boundary
it("the queue refuses readers without posting rights, nonmembers, archived Rooms and unavailable agents", async () => {
  const deps = makeTestDeps();
  const { auth: owner } = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@test.dev", name: "Ada" });
  const { auth: admin } = await personIn(
    deps,
    owner.workspaceId,
    { subject: "bea", email: "bea@test.dev", name: "Bea" },
    "member",
  );
  const { auth: nonmember } = await personIn(
    deps,
    owner.workspaceId,
    { subject: "cy", email: "cy@test.dev", name: "Cy" },
    "member",
  );
  const { auth: other } = await ownerOfNewWorkspace(deps, { subject: "di", email: "di@test.dev", name: "Di" });
  const room = await createRoom(deps, admin, { name: "Launch" });
  const agent = await createAgent(deps, owner, ATLAS);
  const foreign = await createAgent(deps, other, ATLAS);
  if (!room.ok || !agent.ok || !foreign.ok) throw new Error("No Room or agent");
  const roomId = room.value.id;
  expect((await addRoomAgent(deps, admin, { roomId, agentId: agent.value.id, eventId: randomUUID() })).ok).toBe(true);
  const message = await postMessage(deps, admin, { roomId, eventId: randomUUID(), text: "When do we ship?" });
  if (!message.ok) throw new Error(message.error.code);
  const input = { roomId, triggerSeq: message.value.event.seq, agentIds: [agent.value.id] };
  for (const actor of [owner, nonmember, other]) expect(await queueRuns(deps, actor, input)).toEqual([]);
  for (const agentId of [randomUUID(), foreign.value.id])
    expect(await queueRuns(deps, admin, { ...input, agentIds: [agentId] })).toEqual([]);
  const before = await listRoomEvents(deps, admin, { roomId, limit: 50 });
  expect(before.ok && before.value.events.filter((event) => event.type === "run.state_changed")).toEqual([]);
  expect((await archiveRoom(deps, admin, { roomId, eventId: randomUUID() })).ok).toBe(true);
  expect(await queueRuns(deps, admin, input)).toEqual([]);
  const after = await listRoomEvents(deps, admin, { roomId, limit: 50 });
  expect(after.ok && after.value.events.filter((event) => event.type === "run.state_changed")).toEqual([]);
});

// fails if: the personal help tool bypasses the run's step limit or is offered to anyone except the conversation owner
it("personal help consumes the run's step budget and no tools are offered to another person or workspace", async () => {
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
  await postMessageAndRequestRuns(deps, auth, { roomId, eventId: randomUUID(), text: "How does knowledge work?" });
  const request = deps.runLauncher.launched[0];
  if (!request) throw new Error("No run");
  expect((await changeRunState(deps, auth, { runId: request.runId, status: "working" })).ok).toBe(true);
  const agent = await findAgentRecord(deps.db, auth, request.agentId);
  if (!agent) throw new Error("No Metis");
  let steps = 0;
  const input: RunToolsInput = {
    runId: request.runId,
    roomId,
    agentId: request.agentId,
    agentVersionId: agent.current.id,
    topK: 8,
    received: [],
    step: () => ++steps <= 1,
    permissionsVersion: null,
    onPermissionsChanged: () => undefined,
    runWait: { pollMs: 2000, maxMs: 600000 },
    onProgress: () => undefined,
  };
  const configured = { ...deps, agoraHelp: new Map([["knowledge", "Collections provide knowledge."]]) };
  for (const actor of [owner, other])
    expect(await runTools(configured, actor, input)).toEqual({ tools: [], instructions: null });
  const offered = await runTools(configured, auth, input);
  expect(offered.tools.map((tool) => tool.name)).toEqual(["recall_memory", "read_agora_help"]);
  const tool = offered.tools.find((tool) => tool.name === "read_agora_help");
  if (!tool || "inputSchema" in tool) throw new Error("No help tool");
  const signal = new AbortController().signal;
  expect(await tool.execute({ page: "knowledge" }, signal)).toEqual({
    content: "Collections provide knowledge.",
    resultCount: 1,
  });
  expect(await tool.execute({ page: "knowledge" }, signal)).toEqual({
    content: "The run reached its step limit.",
    resultCount: 0,
  });
  expect(steps).toBe(2);
});

// fails if: the limit is not 100, stops counting across conversations, charges a resend or a Room's message, or is
// shared with another person or workspace
it("a person's 101st personal message in a minute is refused and stored nowhere; a resend, a Room and other people are not", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@test.dev", name: "Ada" });
  const { auth: colleague } = await personIn(
    deps,
    auth.workspaceId,
    { subject: "bea", email: "bea@test.dev", name: "Bea" },
    "member",
  );
  const { auth: stranger } = await ownerOfNewWorkspace(deps, { subject: "cy", email: "cy@test.dev", name: "Cy" });
  const conversations = await Promise.all([createConversation(deps, auth, {}), createConversation(deps, auth, {})]);
  const [first, second] = conversations.map((conversation) => {
    if (!conversation.ok) throw new Error(conversation.error.code);
    return conversation.value.id;
  });
  if (!first || !second) throw new Error("No conversations");
  const eventIds: string[] = [];
  for (let i = 0; i < 100; i++) {
    const eventId = randomUUID();
    eventIds.push(eventId);
    const sent = await postMessage(deps, auth, { roomId: i % 2 ? first : second, eventId, text: `Message ${i}` });
    expect(sent.ok).toBe(true);
  }
  const refused = await postMessage(deps, auth, { roomId: first, eventId: randomUUID(), text: "One too many" });
  expect(refused).toEqual({
    ok: false,
    error: { code: "rate_limited", retryAfterSeconds: expect.any(Number) },
  });
  if (refused.ok || refused.error.code !== "rate_limited") throw new Error("Not refused");
  expect(refused.error.retryAfterSeconds).toBeGreaterThan(0);
  expect(refused.error.retryAfterSeconds).toBeLessThanOrEqual(60);
  const log = await listRoomEvents(deps, auth, { roomId: first, limit: 200 });
  expect(log.ok && log.value.events).toHaveLength(50);
  expect(
    await postMessage(deps, auth, { roomId: second, eventId: eventIds[0] ?? "", text: "Message 0" }),
  ).toMatchObject({ ok: true, value: { resent: true } });
  const [shared] = await listRooms(deps, auth);
  if (!shared) throw new Error("No Room");
  expect(
    (await postMessage(deps, auth, { roomId: shared.id, eventId: randomUUID(), text: "A Room's message" })).ok,
  ).toBe(true);
  for (const person of [colleague, stranger]) {
    const own = await createConversation(deps, person, {});
    if (!own.ok) throw new Error(own.error.code);
    expect((await postMessage(deps, person, { roomId: own.value.id, eventId: randomUUID(), text: "Mine" })).ok).toBe(
      true,
    );
  }
});

it("Metis equips the creation instructions while proposal tools stay scoped to each run", () => {
  expect(METIS_PLATFORM_SKILLS.map((entry) => entry.skill.name)).toEqual(["Agora help", "Build Agents and Skills"]);
  const build = METIS_PLATFORM_SKILLS.find((entry) => entry.skill.name === "Build Agents and Skills");
  expect(build?.tools(new Map())).toEqual([]);
});

// fails if: the visible card is delivered without offering the proposal tool, or the tool loses the run's G0
it("Metis offers an Owner a proposal tool that writes through the generating run", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@test.dev", name: "Ada" });
  const scene = await workingPersonalRun(deps, auth);
  const agent = await findAgentRecord(deps.db, auth, scene.agentId);
  if (!agent) throw new Error("No Metis");
  const input: RunToolsInput = {
    runId: scene.runId,
    roomId: scene.conversationId,
    agentId: scene.agentId,
    agentVersionId: agent.current.id,
    topK: 8,
    received: [],
    step: () => true,
    permissionsVersion: scene.permissionsVersion,
    onPermissionsChanged: () => undefined,
    runWait: { pollMs: 2000, maxMs: 600000 },
    onProgress: () => undefined,
  };
  expect((await runTools(deps, auth, { ...input, permissionsVersion: null })).tools.map((tool) => tool.name)).toEqual([
    "recall_memory",
    "read_agora_help",
  ]);
  const offered = await runTools(deps, auth, input);
  expect(offered.tools.map((tool) => tool.name)).toEqual(["recall_memory", "read_agora_help", "propose_skill"]);
  const proposal = offered.tools.find((tool) => tool.name === "propose_skill");
  if (!proposal || !("inputSchema" in proposal)) throw new Error("No proposal tool");
  expect(
    await proposal.execute(
      {
        name: "Refunds",
        description: "",
        whenToUse: "When a refund is requested.",
        instructions: "Check the order first.",
        toolIds: [],
      },
      new AbortController().signal,
    ),
  ).toEqual({
    content: "The person now sees the proposal and decides on it. Nothing was created.",
    resultCount: 1,
  });
  const log = await listRoomEvents(deps, auth, { roomId: scene.conversationId, limit: 50 });
  if (!log.ok) throw new Error(log.error.code);
  expect(log.value.events.filter((event) => event.type === "creation.proposed")).toHaveLength(1);
});
