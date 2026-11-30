import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { type FakeLinearMcpServer, startFakeLinearMcpServer } from "../../testing/fake-linear-mcp-server.ts";
import { FakeModelProvider } from "../../testing/fakes/model-provider.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { linearTool, toolServerFor } from "../../testing/tools.ts";
import { createAgent, findAgentRecord } from "../agents/index.ts";
import { listRoomEvents } from "../rooms/index.ts";
import { changeRunState } from "../runs/change-run-state.ts";
import { postRunReply } from "../runs/post-run-reply.ts";
import { postMessageAndRequestRuns } from "../runs/request-runs.ts";
import { runMayAnswer } from "../runs/run-access.ts";
import { findRun } from "../runs/runs.repo.ts";
import { runTools } from "../runs/tool-gateway.ts";
import {
  getTalkAudience,
  listOwnConversations,
  listTalkableAgents,
  mayTalkToAgent,
  openConversation,
  setTalkAudience,
  startConversation,
} from "./agent-talk.ts";
import { createSkill } from "./create-skill.ts";
import { addGroupMember, createGroup, removeGroupMember } from "./groups.ts";

// Founder's rule for agents in tests and seeds: GPT-6 Luna.
const LUNA = { id: "gpt-6-luna", name: "GPT-6 Luna", provider: "openai" };
const ORACLE = { name: "Oracle", description: "Answers questions", instructions: "Answer briefly.", model: LUNA.id };

async function workspaceWithAgent() {
  const deps = makeTestDeps({ modelProviders: [new FakeModelProvider([LUNA])] });
  const { auth: owner } = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@test.dev", name: "Ada" });
  const member = async (subject: string) =>
    (await personIn(deps, owner.workspaceId, { subject, email: `${subject}@test.dev`, name: subject }, "member")).auth;
  const [bea, cy] = [await member("bea"), await member("cy")];
  const created = await createAgent(deps, owner, ORACLE);
  if (!created.ok) throw new Error(created.error.code);
  return { deps, owner, bea, cy, agentId: created.value.id };
}

type Deps = Awaited<ReturnType<typeof workspaceWithAgent>>["deps"];

async function conversationWith(deps: Deps, auth: AuthContext, agentId: string) {
  const started = await startConversation(deps, auth, { agentId });
  if (!started.ok) throw new Error(started.error.code);
  return started.value.id;
}

const say = (deps: Deps, auth: AuthContext, roomId: string) =>
  postMessageAndRequestRuns(deps, auth, { roomId, eventId: randomUUID(), text: "What is our refund policy?" });

const NOT_FOUND = { ok: false, error: { code: "room_not_found" } };

// fails if: with the default audience a member cannot open a conversation with the agent, or its message calls Metis
// instead of the agent it was opened with (ADR-0169)
it("with the whole workspace as audience, a member's message in a conversation with the agent calls that agent", async () => {
  const { deps, bea, agentId } = await workspaceWithAgent();
  expect(await listTalkableAgents(deps, bea)).toEqual([{ id: agentId, name: "Oracle" }]);
  const roomId = await conversationWith(deps, bea, agentId);

  expect((await say(deps, bea, roomId)).ok).toBe(true);

  expect(deps.runLauncher.launched).toEqual([expect.objectContaining({ roomId, agentId, requestedBy: bea.userId })]);
  expect(await openConversation(deps, bea, roomId)).toMatchObject({ ok: true, value: { agentId } });
});

// fails if: a chosen audience lets in a member left out of it, or keeps out a chosen person, a person of a chosen group
// while in it, or the Owner who manages the agent
it("with chosen people and groups, only they and who manages the agent talk to it, a group's people while in it", async () => {
  const { deps, owner, bea, cy, agentId } = await workspaceWithAgent();
  const group = await createGroup(deps, owner, { name: "Sales" });
  if (!group.ok) throw new Error(group.error.code);
  const chosen = await setTalkAudience(deps, owner, {
    agentId,
    kind: "chosen",
    userIds: [bea.userId],
    groupIds: [group.value.id],
  });
  expect(chosen).toMatchObject({
    ok: true,
    value: { kind: "chosen", people: [{ id: bea.userId, name: "bea" }], groups: [{ name: "Sales" }], canChange: true },
  });

  expect(await startConversation(deps, cy, { agentId })).toEqual({ ok: false, error: { code: "agent_not_found" } });
  expect(await listTalkableAgents(deps, cy)).toEqual([]);
  expect((await say(deps, bea, await conversationWith(deps, bea, agentId))).ok).toBe(true);
  expect((await say(deps, owner, await conversationWith(deps, owner, agentId))).ok).toBe(true);

  await addGroupMember(deps, owner, { groupId: group.value.id, userId: cy.userId });
  const cyConversation = await conversationWith(deps, cy, agentId);
  expect((await say(deps, cy, cyConversation)).ok).toBe(true);

  await removeGroupMember(deps, owner, { groupId: group.value.id, userId: cy.userId });
  expect(await openConversation(deps, cy, cyConversation)).toEqual({
    ok: false,
    error: { code: "conversation_not_found" },
  });
  expect(await say(deps, cy, cyConversation)).toEqual(NOT_FOUND);
  expect((await listOwnConversations(deps, cy, { limit: 30 })).conversations).toEqual([]);
});

// fails if: a conversation opened while the agent was for everyone stays open, and its queued run answers, after the
// audience left the person out
it("narrowing the audience closes a conversation already open and keeps its queued run from answering", async () => {
  const { deps, owner, bea, agentId } = await workspaceWithAgent();
  const roomId = await conversationWith(deps, bea, agentId);
  await say(deps, bea, roomId);
  const runId = deps.runLauncher.launched[0]?.runId ?? "";

  await setTalkAudience(deps, owner, { agentId, kind: "chosen", userIds: [], groupIds: [] });

  expect(await openConversation(deps, bea, roomId)).toEqual({ ok: false, error: { code: "conversation_not_found" } });
  expect(await say(deps, bea, roomId)).toEqual(NOT_FOUND);
  const run = await findRun(deps.db, bea, runId);
  if (!run) throw new Error("no run");
  expect(await runMayAnswer(deps, bea, run)).toEqual({ ok: false, error: { code: "requester_lost_access" } });
  // Revision of 2026-11-28: its history too, as a reconnection of its stream reads it.
  expect(await listRoomEvents({ ...deps, conversationTalk: mayTalkToAgent }, bea, { roomId, limit: 50 })).toEqual(
    NOT_FOUND,
  );
});

// fails if: a member who does not manage the agent changes its audience, or a person or group of another workspace is
// accepted into it
it("only who manages the agent sets its audience, with people and groups of its own workspace", async () => {
  const { deps, owner, bea, agentId } = await workspaceWithAgent();
  const { auth: stranger } = await ownerOfNewWorkspace(deps, { subject: "zed", email: "zed@test.dev", name: "Zed" });
  const foreignGroup = await createGroup(deps, stranger, { name: "Elsewhere" });
  if (!foreignGroup.ok) throw new Error(foreignGroup.error.code);
  const everyone = { agentId, kind: "workspace" as const, userIds: [], groupIds: [] };

  expect(await setTalkAudience(deps, bea, everyone)).toEqual({ ok: false, error: { code: "forbidden" } });
  expect(await setTalkAudience(deps, owner, { ...everyone, kind: "chosen", userIds: [stranger.userId] })).toEqual({
    ok: false,
    error: { code: "person_not_found" },
  });
  expect(
    await setTalkAudience(deps, owner, { ...everyone, kind: "chosen", groupIds: [foreignGroup.value.id] }),
  ).toEqual({ ok: false, error: { code: "group_not_found" } });
  expect(await getTalkAudience(deps, bea, agentId)).toEqual({
    ok: true,
    value: { kind: "workspace", people: [], groups: [], canChange: false, choices: null },
  });
});

// fails if: a person of another workspace opens a conversation with the agent, reads or changes its audience
it("another workspace finds no agent to talk to, nor its audience", async () => {
  const { deps, agentId } = await workspaceWithAgent();
  const { auth: stranger } = await ownerOfNewWorkspace(deps, { subject: "zed", email: "zed@test.dev", name: "Zed" });
  const notFound = { ok: false, error: { code: "agent_not_found" } };

  expect(await startConversation(deps, stranger, { agentId })).toEqual(notFound);
  expect(await getTalkAudience(deps, stranger, agentId)).toEqual(notFound);
  expect(
    await setTalkAudience(deps, stranger, { agentId, kind: "chosen", userIds: [stranger.userId], groupIds: [] }),
  ).toEqual(notFound);
  expect(await listTalkableAgents(deps, stranger)).toEqual([]);
});

// fails if: a reply generated while the person was in a chosen group is posted after they left it, or a new grant does
// not bring the conversation, its suggestions and its answers back (revision of 2026-11-28)
it("leaving the group stops the reply at the post, and joining again brings the conversation back", async () => {
  const { deps, owner, cy, agentId } = await workspaceWithAgent();
  const group = await createGroup(deps, owner, { name: "Sales" });
  if (!group.ok) throw new Error(group.error.code);
  await setTalkAudience(deps, owner, { agentId, kind: "chosen", userIds: [], groupIds: [group.value.id] });
  await addGroupMember(deps, owner, { groupId: group.value.id, userId: cy.userId });
  const roomId = await conversationWith(deps, cy, agentId);
  await say(deps, cy, roomId);
  const runId = deps.runLauncher.launched[0]?.runId ?? "";
  await changeRunState(deps, cy, { runId, status: "working" });

  await removeGroupMember(deps, owner, { groupId: group.value.id, userId: cy.userId });
  await postRunReply(deps, cy, { runId, text: "Refunds take five days." });
  expect(await listTalkableAgents(deps, cy)).toEqual([]);

  await addGroupMember(deps, owner, { groupId: group.value.id, userId: cy.userId });
  expect(await listTalkableAgents(deps, cy)).toEqual([{ id: agentId, name: "Oracle" }]);
  expect((await listOwnConversations(deps, cy, { limit: 30 })).conversations.map((each) => each.id)).toEqual([roomId]);
  const log = await listRoomEvents({ ...deps, conversationTalk: mayTalkToAgent }, cy, { roomId, limit: 50 });
  if (!log.ok) throw new Error(log.error.code);
  expect(log.value.events.filter((event) => event.type === "message.posted").map((event) => event.author.type)).toEqual(
    ["user"],
  );
  expect((await say(deps, cy, roomId)).ok).toBe(true);
});

// fails if: a person of the audience opens another person's conversation with the agent, or a reading without the
// Library's check of the audience opens a conversation with an agent
it("a conversation with an agent is its owner's alone, and a reading that forgot the audience finds none", async () => {
  const { deps, bea, cy, agentId } = await workspaceWithAgent();
  const roomId = await conversationWith(deps, bea, agentId);
  const withTalk = { ...deps, conversationTalk: mayTalkToAgent };

  expect(await openConversation(deps, cy, roomId)).toEqual({ ok: false, error: { code: "conversation_not_found" } });
  expect(await listRoomEvents(withTalk, cy, { roomId, limit: 50 })).toEqual(NOT_FOUND);
  expect(await say(deps, cy, roomId)).toEqual(NOT_FOUND);
  expect(await listRoomEvents(deps, bea, { roomId, limit: 50 })).toEqual(NOT_FOUND);
  expect((await listRoomEvents(withTalk, bea, { roomId, limit: 50 })).ok).toBe(true);
});

let linear: FakeLinearMcpServer | undefined;
afterEach(async () => {
  await linear?.close();
  linear = undefined;
});

// fails if: in a personal conversation the catalog agent gets a Tool, its own or one a Skill of it brings, or Metis's
// (ADR-0169: Tools and Collections there are out of scope, revision of 2026-11-28)
it("in a personal conversation the agent gets no Tool, not even one its Skill brings", async () => {
  const token = "lin_api_dedicated-account";
  linear = await startFakeLinearMcpServer(token);
  const deps = makeTestDeps({ modelProviders: [new FakeModelProvider([LUNA])], toolServer: toolServerFor(linear) });
  const { auth: owner } = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@test.dev", name: "Ada" });
  const toolId = await linearTool(deps, owner, linear, { token, read: ["list_issues"] });
  const skill = await createSkill(deps, owner, {
    name: "Triage",
    description: "Sorts issues",
    whenToUse: "When asked about issues.",
    instructions: "List the issues first.",
    toolIds: [toolId],
  });
  if (!skill.ok) throw new Error(skill.error.code);
  const created = await createAgent(deps, owner, { ...ORACLE, toolIds: [toolId], skillIds: [skill.value.id] });
  if (!created.ok) throw new Error(created.error.code);
  const roomId = await conversationWith(deps, owner, created.value.id);
  await say(deps, owner, roomId);
  const runId = deps.runLauncher.launched[0]?.runId ?? "";
  const agent = await findAgentRecord(deps.db, owner, created.value.id);
  if (!agent) throw new Error("no agent");

  const offered = await runTools(deps, owner, {
    runId,
    roomId,
    agentId: agent.id,
    agentVersionId: agent.current.id,
    topK: 8,
    received: [],
    step: () => true,
    permissionsVersion: null,
    onPermissionsChanged: () => undefined,
    runWait: { pollMs: 2000, maxMs: 600000 },
    onProgress: () => undefined,
  });

  expect(offered).toEqual({ tools: [], instructions: null });
});
