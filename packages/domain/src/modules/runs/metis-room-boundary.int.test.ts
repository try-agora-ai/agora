import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { ATLAS, mentionOf, roomWithAgent } from "../../testing/runs.ts";
import { archiveAgent, createAgent, editAgent, getAgent, restoreAgent } from "../agents/index.ts";
import { requestAgentAccess } from "../library/index.ts";
import {
  addRoomAgent,
  createConversation,
  createRoom,
  listAgentRooms,
  listRooms,
  postMessage,
  removeRoomAgent,
} from "../rooms/index.ts";
import { changeRunState } from "./change-run-state.ts";
import { endRunWithoutReply } from "./end-run-without-reply.ts";
import { listRunsNeedingAttention } from "./list-runs-needing-attention.ts";
import { storePersonalRunReply } from "./personal-run-replies.ts";
import { queueRuns } from "./queue-runs.ts";
import { postMessageAndRequestRuns } from "./request-runs.ts";
import { retryRun } from "./retry-run.ts";
import { runMayAnswer } from "./run-access.ts";
import { buildRunContext } from "./run-context.ts";
import { findRun } from "./runs.repo.ts";

// #799: the walls around Metis are decided by origin. These cases are the other side of each wall: what the workspace's
// own agents and Rooms keep, so that a guard that refuses everything does not pass for one that refuses Metis.

const ada = { subject: "ada", email: "ada@test.dev", name: "Ada" };
const cy = { subject: "cy", email: "cy@test.dev", name: "Cy" };

// fails if: an origin guard refuses the workspace's own agent along with Metis, or a catalog rule stops working
it("the workspace's own agent stays reachable through the catalog and the Rooms", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const { auth: stranger } = await ownerOfNewWorkspace(deps, cy);

  expect(await getAgent(deps, owner, agentId)).toMatchObject({ ok: true, value: { name: "Atlas" } });
  expect(await listAgentRooms(deps, owner, agentId)).toMatchObject({
    ok: true,
    value: { rooms: [{ id: roomId }], otherRooms: 0 },
  });
  expect((await editAgent(deps, owner, agentId, { ...ATLAS, description: "Sums up the Room" })).ok).toBe(true);
  // Atlas knows no Collection: past the wall, there is simply nothing to ask for.
  expect(await requestAgentAccess(deps, owner, { agentId, eventId: randomUUID() })).toEqual({
    ok: false,
    error: { code: "nothing_to_request" },
  });
  expect(await createAgent(deps, owner, { ...ATLAS, name: "atlas" })).toEqual({
    ok: false,
    error: { code: "agent_name_taken" },
  });

  const other = await createRoom(deps, owner, { name: "Launch" });
  if (!other.ok) throw new Error(other.error.code);
  const add = (id: string) => addRoomAgent(deps, owner, { roomId: other.value.id, eventId: randomUUID(), agentId: id });
  expect(await add(randomUUID())).toEqual({ ok: false, error: { code: "agent_not_found" } });
  expect((await archiveAgent(deps, owner, agentId)).ok).toBe(true);
  expect(await add(agentId)).toEqual({ ok: false, error: { code: "agent_archived" } });
  expect((await restoreAgent(deps, owner, agentId, {})).ok).toBe(true);
  expect((await add(agentId)).ok).toBe(true);

  for (const result of [await getAgent(deps, stranger, agentId), await listAgentRooms(deps, stranger, agentId)])
    expect(result).toEqual({ ok: false, error: { code: "agent_not_found" } });
});

// fails if: a taken name is answered as another mistake of the same request, since only the unique index would catch it
it("a taken name is the first answer to a new agent, before its Tools are looked at", async () => {
  const deps = makeTestDeps();
  const { owner } = await roomWithAgent(deps, ada);
  const tool = randomUUID();
  expect(await createAgent(deps, owner, { ...ATLAS, name: "Free", toolIds: [tool] })).toEqual({
    ok: false,
    error: { code: "tool_not_found" },
  });
  expect(await createAgent(deps, owner, { ...ATLAS, name: "atlas", toolIds: [tool] })).toEqual({
    ok: false,
    error: { code: "agent_name_taken" },
  });
});

// fails if: a Room's message depends on Metis's model catalog, calls Metis, or loses the agent it mentions
it("a Room's message neither needs nor calls Metis, and a mentioned agent still runs", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  deps.modelProviders = [];
  const post = (text: string) =>
    postMessageAndRequestRuns(deps, owner, { roomId, eventId: randomUUID(), text, ...mentionOf(text, agentId) });

  expect((await post("Nobody is called here")).ok).toBe(true);
  expect(deps.runLauncher.launched).toEqual([]);
  expect((await post("@Atlas sum it up")).ok).toBe(true);
  expect(deps.runLauncher.launched.map((request) => request.agentId)).toEqual([agentId]);
});

// fails if: a person's mention in a conversation reaches Metis instead of being refused as in any Room
it("a mention in a personal conversation is refused without asking Metis's model", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const catalog = await createAgent(deps, auth, ATLAS);
  const conversation = await createConversation(deps, auth, {});
  if (!catalog.ok || !conversation.ok) throw new Error("No agent or conversation");
  deps.modelProviders = [];
  const text = "@Atlas sum it up";
  expect(
    await postMessageAndRequestRuns(deps, auth, {
      roomId: conversation.value.id,
      eventId: randomUUID(),
      text,
      ...mentionOf(text, catalog.value.id),
    }),
  ).toEqual({
    ok: false,
    error: { code: "mention_not_available", mention: { type: "agent", id: catalog.value.id } },
  });
  expect(deps.runLauncher.launched).toEqual([]);
});

// fails if: a Room's agent is told it is in a private conversation, Metis that it is in a Room, or Metis loses its Skill
it("the run's context tells a Room from a personal conversation, and equips Metis with its Skill", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, requestSeq, agentId } = await roomWithAgent(deps, ada);
  // A Room's run reads up to the message that called it, whatever was said after, even before the run was written.
  await postMessage(deps, owner, { roomId, eventId: randomUUID(), text: "zqbetween" });
  const [room] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  const [general] = await listRooms(deps, owner);
  const inRoom = await buildRunContext(deps, owner, { runId: room?.runId ?? "", contextTokens: 10_000 });
  if (!inRoom.ok) throw new Error(inRoom.error.code);
  expect(inRoom.value.contextSuffix).toContain(`- You are Atlas, an agent in the Room "${general?.name}".`);
  expect(inRoom.value.contextSuffix).toContain("- In the Room: the people Ada; the agents Atlas.");
  expect(inRoom.value.systemPrompt).not.toContain("private conversation");
  expect(inRoom.value.contextSuffix).not.toContain("private conversation");
  expect(inRoom.value.systemPrompt).not.toContain("Agora help");
  expect(inRoom.value.messages.join("\n")).toContain("@Atlas sum it up");
  expect(inRoom.value.messages.join("\n")).not.toContain("zqbetween");

  const conversation = await createConversation(deps, owner, {});
  if (!conversation.ok) throw new Error(conversation.error.code);
  await postMessageAndRequestRuns(deps, owner, { roomId: conversation.value.id, eventId: randomUUID(), text: "Hi" });
  const metis = deps.runLauncher.launched.find((request) => request.roomId === conversation.value.id);
  const personal = await buildRunContext(deps, owner, { runId: metis?.runId ?? "", contextTokens: 10_000 });
  if (!personal.ok) throw new Error(personal.error.code);
  expect(personal.value.contextSuffix).toContain("- You are Metis, the assistant in this private conversation.");
  expect(personal.value.contextSuffix).toContain("- The person in this private conversation: Ada.");
  expect(personal.value.systemPrompt).not.toContain("an agent in the Room");
  expect(personal.value.contextSuffix).not.toContain("an agent in the Room");
  expect(personal.value.systemPrompt).toContain("Agora help");
});

// fails if: a Room's reply takes the private path, or a run answers after its agent left the Room
it("a Room run keeps no private buffer, and ends when its agent leaves the Room", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, requestSeq, agentId } = await roomWithAgent(deps, ada);
  const [queued] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  const runId = queued?.runId ?? "";
  expect(await storePersonalRunReply(deps, owner, { runId, text: "Stays in the workflow" })).toBeUndefined();
  const run = await findRun(deps.db, owner, runId);
  if (!run) throw new Error("No run");
  expect(await runMayAnswer(deps, owner, run)).toEqual({ ok: true, value: undefined });
  expect((await removeRoomAgent(deps, owner, { roomId, eventId: randomUUID(), agentId })).ok).toBe(true);
  expect(await runMayAnswer(deps, owner, run)).toEqual({ ok: false, error: { code: "agent_not_in_room" } });
});

// fails if: a failed Room run is launched again for an agent archived or gone, or its line hides the way to the run
it("a failed Room run shows its line and is not tried again once its agent is archived or gone", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, requestSeq, agentId } = await roomWithAgent(deps, ada);
  const [queued] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  const runId = queued?.runId ?? "";
  await changeRunState(deps, owner, { runId, status: "working" });
  await endRunWithoutReply(deps, owner, { runId, outcome: "model_unavailable" });
  const lines = await listRunsNeedingAttention(deps, owner, { roomId });
  expect(lines.ok && lines.value).toEqual([expect.objectContaining({ runId, canSeeRun: true, canRetry: true })]);

  const refused = { ok: false, error: { code: "run_not_retryable" } };
  expect((await archiveAgent(deps, owner, agentId)).ok).toBe(true);
  expect(await retryRun(deps, owner, { roomId, runId })).toEqual(refused);
  expect((await restoreAgent(deps, owner, agentId, {})).ok).toBe(true);
  expect((await removeRoomAgent(deps, owner, { roomId, eventId: randomUUID(), agentId })).ok).toBe(true);
  expect(await retryRun(deps, owner, { roomId, runId })).toEqual(refused);
  expect(deps.runLauncher.launched.filter((request) => request.runId !== runId)).toEqual([]);
});

// fails if: the wait of a personal conversation reaches a Room, where a run is tried again beside another at work
it("a failed Room run is tried again while another run of the Room works", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, requestSeq, agentId } = await roomWithAgent(deps, ada);
  const [failed] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  const failedId = failed?.runId ?? "";
  await changeRunState(deps, owner, { runId: failedId, status: "working" });
  await endRunWithoutReply(deps, owner, { runId: failedId, outcome: "model_unavailable" });
  const text = "@Atlas one more";
  await postMessageAndRequestRuns(deps, owner, { roomId, eventId: randomUUID(), text, ...mentionOf(text, agentId) });

  const lines = await listRunsNeedingAttention(deps, owner, { roomId });
  expect(lines.ok && lines.value.map((line) => line.canRetry)).toEqual([true]);
  expect((await retryRun(deps, owner, { roomId, runId: failedId })).ok).toBe(true);
});

// fails if: a Room run's end launches the Room's other queued runs, which are the agenda's and the sweep's (ADR-0034)
it("the end of a Room run launches nothing else of the Room", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const ask = (text: string) =>
    postMessageAndRequestRuns(deps, owner, { roomId, eventId: randomUUID(), text, ...mentionOf(text, agentId) });
  await ask("@Atlas one");
  const first = deps.runLauncher.launched[0]?.runId ?? "";
  await changeRunState(deps, owner, { runId: first, status: "working" });
  deps.runLauncher.failNext(new Error("Temporal unavailable"));
  await ask("@Atlas two");
  expect(deps.runLauncher.launched).toHaveLength(1);
  await endRunWithoutReply(deps, owner, { runId: first, outcome: "model_unavailable" });
  expect(deps.runLauncher.launched).toHaveLength(1);
});
