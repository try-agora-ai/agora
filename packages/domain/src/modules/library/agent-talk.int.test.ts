import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeModelProvider } from "../../testing/fakes/model-provider.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { createAgent } from "../agents/index.ts";
import { listRoomEvents } from "../rooms/index.ts";
import { postMessageAndRequestRuns } from "../runs/request-runs.ts";
import { runMayAnswer } from "../runs/run-access.ts";
import { findRun } from "../runs/runs.repo.ts";
import {
  getTalkAudience,
  listOwnConversations,
  listTalkableAgents,
  openConversation,
  setTalkAudience,
  startConversation,
} from "./agent-talk.ts";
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
  const log = await listRoomEvents(deps, bea, { roomId, limit: 50 });
  expect(log.ok && log.value.events.filter((event) => event.type === "message.posted")).toHaveLength(1);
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
    value: { kind: "workspace", people: [], groups: [], canChange: false },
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
