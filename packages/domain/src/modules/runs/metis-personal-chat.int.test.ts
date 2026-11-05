import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { ATLAS } from "../../testing/runs.ts";
import { archiveAgent, createAgent, editAgent, getAgent, listAgents } from "../agents/index.ts";
import {
  addRoomAgent,
  createConversation,
  getRoom,
  listAgentRooms,
  listRoomEvents,
  listRooms,
} from "../rooms/index.ts";
import { postMessageAndRequestRuns } from "./request-runs.ts";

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
  const [room] = await listRooms(deps, auth);
  if (!room) throw new Error("no Room");
  for (const actor of [auth, other]) {
    expect(await getAgent(deps, actor, agentId)).toEqual({ ok: false, error: { code: "agent_not_found" } });
    expect(await listAgentRooms(deps, actor, agentId)).toEqual({ ok: false, error: { code: "agent_not_found" } });
    expect(await editAgent(deps, actor, agentId, ATLAS)).toEqual({ ok: false, error: { code: "agent_not_found" } });
    expect(await archiveAgent(deps, actor, agentId)).toEqual({ ok: false, error: { code: "agent_not_found" } });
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
