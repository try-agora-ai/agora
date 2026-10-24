import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { archiveAgent, createAgent, restoreAgent } from "../agents/index.ts";
import { entryAccess } from "../library/index.ts";
import { addRoomAgent } from "./add-room-agent.ts";
import { addRoomMember } from "./add-room-member.ts";
import { createRoom } from "./create-room.ts";
import { getRoom } from "./get-room.ts";
import { listAgentRooms } from "./list-agent-rooms.ts";
import { listRoomEvents } from "./list-room-events.ts";
import { removeRoomAgent } from "./remove-room-agent.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

let eventCounter = 0;
const nextEventId = () => {
  eventCounter += 1;
  return `0199e5c2-7f3a-7b4c-8d5e-${eventCounter.toString().padStart(12, "0")}`;
};

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const zed = { subject: "google-zed", email: "zed@other.test", name: "Zed" };

async function agentOf(deps: TestDeps, auth: AuthContext, name: string): Promise<string> {
  const created = await createAgent(deps, auth, {
    name,
    description: "",
    instructions: "Be brief.",
    model: "test-small",
  });
  if (!created.ok) throw new Error(created.error.code);
  return created.value.id;
}

/** Ada owns the workspace and is the admin of Launch; Bea is an ordinary member of it. */
async function scenario(deps: TestDeps) {
  const owner = await ownerOfNewWorkspace(deps, ada);
  const room = await createRoom(deps, owner.auth, { name: "Launch" });
  if (!room.ok) throw new Error(room.error.code);
  const member = await personIn(deps, owner.auth.workspaceId, bea, "member");
  const added = await addRoomMember(
    deps,
    owner.auth,
    {
      roomId: room.value.id,
      eventId: nextEventId(),
      userId: member.auth.userId,
    },
    entryAccess,
  );
  if (!added.ok) throw new Error(added.error.code);
  return { ada: owner.auth, bea: member.auth, roomId: room.value.id };
}

const add = (deps: TestDeps, actor: AuthContext, roomId: string, agentId: string) =>
  addRoomAgent(deps, actor, { roomId, eventId: nextEventId(), agentId });
const remove = (deps: TestDeps, actor: AuthContext, roomId: string, agentId: string) =>
  removeRoomAgent(deps, actor, { roomId, eventId: nextEventId(), agentId });
const codeOf = (result: { ok: boolean; error?: { code: string } }) => (result.ok ? "ok" : result.error?.code);

async function agentsSeenBy(deps: TestDeps, viewer: AuthContext, roomId: string) {
  const room = await getRoom(deps, viewer, roomId);
  if (!room.ok) throw new Error(room.error.code);
  return room.value.agents.map((agent) => `${agent.name}${agent.archived ? ":archived" : ""}`);
}

async function lastEvent(deps: TestDeps, viewer: AuthContext, roomId: string) {
  const page = await listRoomEvents(deps, viewer, { roomId, limit: 50 });
  if (!page.ok) throw new Error(page.error.code);
  const event = page.value.events.at(-1);
  return event && { type: event.type, payload: event.payload, author: "id" in event.author && event.author.id };
}

// fails if: an admin cannot add an agent, the Room does not list it, or the change leaves no event in the log
it("an admin adds an agent of the catalog; the Room lists it and the log records agent.added", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId } = await scenario(deps);
  const atlas = await agentOf(deps, ada, "Atlas");

  expect(codeOf(await add(deps, ada, roomId, atlas))).toBe("ok");

  expect(await agentsSeenBy(deps, bea, roomId)).toEqual(["Atlas"]);
  expect(await lastEvent(deps, bea, roomId)).toEqual({
    type: "agent.added",
    payload: { agentId: atlas, name: "Atlas" },
    author: ada.userId,
  });
});

// fails if: a member who is not an admin adds or removes an agent, or the refused change writes anything
it("an ordinary member can neither add nor remove an agent, and nothing changes", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId } = await scenario(deps);
  const atlas = await agentOf(deps, ada, "Atlas");
  const nova = await agentOf(deps, ada, "Nova");
  await add(deps, ada, roomId, atlas);

  expect(codeOf(await add(deps, bea, roomId, nova))).toBe("not_room_admin");
  expect(codeOf(await remove(deps, bea, roomId, atlas))).toBe("not_room_admin");

  expect(await agentsSeenBy(deps, ada, roomId)).toEqual(["Atlas"]);
  expect((await lastEvent(deps, ada, roomId))?.type).toBe("agent.added");
});

// fails if: an archived agent, one of another workspace or one already in the Room is added
it("an archived agent, an agent of another workspace and an agent already in the Room are not added", async () => {
  const deps = makeTestDeps();
  const { ada, roomId } = await scenario(deps);
  const atlas = await agentOf(deps, ada, "Atlas");
  const old = await agentOf(deps, ada, "Old");
  await archiveAgent(deps, ada, old);
  const other = await ownerOfNewWorkspace(deps, zed, "Other");
  const foreign = await agentOf(deps, other.auth, "Foreign");
  await add(deps, ada, roomId, atlas);

  expect(codeOf(await add(deps, ada, roomId, old))).toBe("agent_archived");
  expect(codeOf(await add(deps, ada, roomId, foreign))).toBe("agent_not_found");
  expect(codeOf(await add(deps, ada, roomId, atlas))).toBe("agent_already_in_room");
  expect(await agentsSeenBy(deps, ada, roomId)).toEqual(["Atlas"]);
});

// fails if: removing does not take the agent out of the Room, leaves no event, or keeps it from being added again
it("an admin removes an agent: the Room stops listing it, the log records agent.removed, and it can come back", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId } = await scenario(deps);
  const atlas = await agentOf(deps, ada, "Atlas");
  await add(deps, ada, roomId, atlas);

  expect(codeOf(await remove(deps, ada, roomId, atlas))).toBe("ok");
  expect(await agentsSeenBy(deps, bea, roomId)).toEqual([]);
  expect(await lastEvent(deps, bea, roomId)).toEqual({
    type: "agent.removed",
    payload: { agentId: atlas, name: "Atlas" },
    author: ada.userId,
  });
  expect(codeOf(await remove(deps, ada, roomId, atlas))).toBe("agent_not_in_room");

  expect(codeOf(await add(deps, ada, roomId, atlas))).toBe("ok");
  expect(await agentsSeenBy(deps, bea, roomId)).toEqual(["Atlas"]);
});

// fails if: archiving the agent in the catalog takes it out of the Room, or restoring needs it to be added again
it("an agent archived in the catalog stays in the Room marked archived, and is back as it was when restored", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId } = await scenario(deps);
  const atlas = await agentOf(deps, ada, "Atlas");
  await add(deps, ada, roomId, atlas);

  await archiveAgent(deps, ada, atlas);
  expect(await agentsSeenBy(deps, bea, roomId)).toEqual(["Atlas:archived"]);

  await restoreAgent(deps, ada, atlas, {});
  expect(await agentsSeenBy(deps, bea, roomId)).toEqual(["Atlas"]);
});

// fails if: sending the same event_id again adds the agent twice or writes a second event
it("resending an addition with the same event_id returns the stored event and adds nothing", async () => {
  const deps = makeTestDeps();
  const { ada, roomId } = await scenario(deps);
  const atlas = await agentOf(deps, ada, "Atlas");
  const eventId = nextEventId();

  const first = await addRoomAgent(deps, ada, { roomId, eventId, agentId: atlas });
  const again = await addRoomAgent(deps, ada, { roomId, eventId, agentId: atlas });

  // seq 1 is Bea's member.added.
  expect(first.ok && again.ok && [first.value.resent, again.value.resent, again.value.event.seq]).toEqual([
    false,
    true,
    2,
  ]);
  expect(await agentsSeenBy(deps, ada, roomId)).toEqual(["Atlas"]);
});

// fails if: a resend returns the stored agent change to someone who may not make it, or to another operation (ADR-0030)
it("a resend of an agent change reaches only an admin, and the eventId of another operation is a conflict", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId } = await scenario(deps);
  const atlas = await agentOf(deps, ada, "Atlas");
  const eventId = nextEventId();
  expect(codeOf(await addRoomAgent(deps, ada, { roomId, eventId, agentId: atlas }))).toBe("ok");

  const byMember = await addRoomAgent(deps, bea, { roomId, eventId, agentId: atlas });
  const asRemoval = await removeRoomAgent(deps, ada, { roomId, eventId, agentId: atlas });

  expect([codeOf(byMember), codeOf(asRemoval)]).toEqual(["not_room_admin", "event_id_conflict"]);
  expect(await agentsSeenBy(deps, ada, roomId)).toEqual(["Atlas"]);
});

// fails if: a person of another workspace adds an agent to this Room or learns that it exists
it("a person of another workspace gets room_not_found", async () => {
  const deps = makeTestDeps();
  const { ada, roomId } = await scenario(deps);
  const atlas = await agentOf(deps, ada, "Atlas");
  const other = await ownerOfNewWorkspace(deps, zed, "Other");

  expect(codeOf(await add(deps, other.auth, roomId, atlas))).toBe("room_not_found");
  expect(await agentsSeenBy(deps, ada, roomId)).toEqual([]);
});

// fails if: the archive confirmation names a Room the person cannot see, or miscounts the others
it("the Rooms of an agent name those the person is in and count the others; another workspace finds no agent", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId } = await scenario(deps);
  const atlas = await agentOf(deps, ada, "Atlas");
  const hidden = await createRoom(deps, ada, { name: "Board" });
  const empty = await createRoom(deps, ada, { name: "Empty" });
  if (!hidden.ok || !empty.ok) throw new Error("rooms not created");
  await add(deps, ada, roomId, atlas);
  await add(deps, ada, hidden.value.id, atlas);
  await add(deps, ada, empty.value.id, atlas);
  await remove(deps, ada, empty.value.id, atlas);
  const other = await ownerOfNewWorkspace(deps, zed, "Other");

  const seenByBea = await listAgentRooms(deps, bea, atlas);
  expect(
    seenByBea.ok && { rooms: seenByBea.value.rooms.map((room) => room.name), others: seenByBea.value.otherRooms },
  ).toEqual({ rooms: ["Launch"], others: 1 });
  const seenByAda = await listAgentRooms(deps, ada, atlas);
  expect(
    seenByAda.ok && { rooms: seenByAda.value.rooms.map((room) => room.name), others: seenByAda.value.otherRooms },
  ).toEqual({ rooms: ["Board", "Launch"], others: 0 });
  expect(codeOf(await listAgentRooms(deps, other.auth, atlas))).toBe("agent_not_found");
});
