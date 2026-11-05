import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { ATLAS } from "../../testing/runs.ts";
import { createAgent, findAgentRecord } from "../agents/index.ts";
import {
  addRoomAgent,
  archiveRoom,
  createConversation,
  createRoom,
  listRoomEvents,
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
  expect(offered.tools.map((tool) => tool.name)).toEqual(["read_agora_help"]);
  const tool = offered.tools[0];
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
