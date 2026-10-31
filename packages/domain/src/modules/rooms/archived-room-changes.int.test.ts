import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { personIn } from "../../testing/people.ts";
import { memberOfRoom, mentionOf, roomWithAgent } from "../../testing/runs.ts";
import { createCollection, entryAccess, grantAccess, linkCollection, unlinkCollection } from "../library/index.ts";
import { queueRuns } from "../runs/index.ts";
import { addRoomAgent } from "./add-room-agent.ts";
import { addRoomMember } from "./add-room-member.ts";
import { archiveRoom } from "./archive-room.ts";
import { changeMemberRole } from "./change-member-role.ts";
import { createRoom } from "./create-room.ts";
import { listAllRooms } from "./list-all-rooms.ts";
import { postMessage } from "./post-message.ts";
import { removeRoomAgent } from "./remove-room-agent.ts";
import { removeRoomMember } from "./remove-room-member.ts";
import { searchWork } from "./search-work.ts";

// #711: an archived Room keeps its people, roles, agents and Collections until it is restored, and only leaving it
// stays open; All rooms says which Room is the General, and the search of Work which Rooms are archived.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const cid = { subject: "google-cid", email: "cid@acme.test", name: "Cid" };

/** Ada's Room "Launch", with Atlas, Bea, a linked Collection and a message about mangoes, archived by Ada. */
async function archivedLaunch(deps: TestDeps) {
  const { owner, agentId } = await roomWithAgent(deps, ada);
  const created = await createRoom(deps, owner, { name: "Launch" });
  if (!created.ok) throw new Error(created.error.code);
  const roomId = created.value.id;
  const added = await addRoomAgent(deps, owner, { roomId, eventId: randomUUID(), agentId });
  if (!added.ok) throw new Error(added.error.code);
  const member = await memberOfRoom(deps, owner, roomId, bea);
  const collection = await createCollection(deps, owner, { name: "Specs", items: [] });
  if (!collection.ok) throw new Error(collection.error.code);
  const collectionId = collection.value.id;
  const granted = await grantAccess(deps, owner, { collectionId, userId: member.userId });
  if (!granted.ok) throw new Error(granted.error.code);
  const linked = await linkCollection(deps, owner, { roomId, eventId: randomUUID(), collectionId });
  if (!linked.ok) throw new Error(linked.error.code);
  const text = "The mango plan, from before";
  const posted = await postMessage(deps, owner, { roomId, eventId: randomUUID(), text, ...mentionOf(text, agentId) });
  if (!posted.ok) throw new Error(posted.error.code);
  const archived = await archiveRoom(deps, owner, { roomId, eventId: randomUUID() });
  if (!archived.ok) throw new Error(archived.error.code);
  return { owner, bea: member, roomId, agentId, collectionId, generalId: (await generalOf(deps, owner)) ?? "" };
}

async function generalOf(deps: TestDeps, owner: Awaited<ReturnType<typeof roomWithAgent>>["owner"]) {
  const all = await listAllRooms(deps, owner);
  return all.ok ? all.value.find((room) => room.isDefault)?.id : undefined;
}

// fails if: an archived Room lets an admin remove a person or an agent, change a role or unlink a Collection, or keeps
// a member from leaving it
it("an archived Room refuses removing people and agents, changing roles and unlinking Collections; leaving stays", async () => {
  const deps = makeTestDeps();
  const { owner, bea: beaAuth, roomId, agentId, collectionId } = await archivedLaunch(deps);
  const refused = { ok: false, error: { code: "room_archived" } };

  expect(await removeRoomMember(deps, owner, { roomId, eventId: randomUUID(), userId: beaAuth.userId })).toEqual(
    refused,
  );
  expect(
    await changeMemberRole(deps, owner, { roomId, eventId: randomUUID(), userId: beaAuth.userId, role: "admin" }),
  ).toEqual(refused);
  expect(await removeRoomAgent(deps, owner, { roomId, eventId: randomUUID(), agentId })).toEqual(refused);
  expect(await unlinkCollection(deps, owner, { roomId, eventId: randomUUID(), collectionId })).toEqual(refused);

  // Who may not manage the Collections is told so first, as before the archive.
  expect(await unlinkCollection(deps, beaAuth, { roomId, eventId: randomUUID(), collectionId })).toEqual({
    ok: false,
    error: { code: "not_room_admin" },
  });
  const left = await removeRoomMember(deps, beaAuth, { roomId, eventId: randomUUID(), userId: beaAuth.userId });
  expect(left.ok && left.value.event.type).toBe("member.removed");
});

// fails if: All rooms does not say which Room is the General, or the search finds an archived Room or its message
// without saying it is archived
it("All rooms marks the General, and the search marks the archived Room and its messages", async () => {
  const deps = makeTestDeps();
  const { owner, generalId } = await archivedLaunch(deps);
  const posted = await postMessage(deps, owner, { roomId: generalId, eventId: randomUUID(), text: "Mango, today" });
  if (!posted.ok) throw new Error(posted.error.code);

  const all = await listAllRooms(deps, owner);
  const found = await searchWork(deps, owner, { query: "mango" });
  const named = await searchWork(deps, owner, { query: "n" });

  expect(all.ok && all.value.map((room) => [room.name, room.isDefault, room.archived]).sort()).toEqual([
    ["General", true, false],
    ["Launch", false, true],
  ]);
  expect(found.messages.map((message) => [message.roomName, message.roomArchived]).sort()).toEqual([
    ["General", false],
    ["Launch", true],
  ]);
  expect(named.rooms.map((room) => [room.name, room.archived])).toEqual([
    ["General", false],
    ["Launch", true],
  ]);
});

// fails if: a Room that is not archived stops taking a person added by its admin, or a run its member asks for
it("a Room that is not archived still takes a person added by its admin and a run a member asks for", async () => {
  const deps = makeTestDeps();
  const { owner, agentId } = await roomWithAgent(deps, ada);
  const roomId = (await generalOf(deps, owner)) ?? "";
  const person = await personIn(deps, owner.workspaceId, cid, "member");

  const added = await addRoomMember(
    deps,
    owner,
    { roomId, eventId: randomUUID(), userId: person.auth.userId },
    entryAccess,
  );
  const text = "@Atlas once more";
  const posted = await postMessage(deps, owner, { roomId, eventId: randomUUID(), text, ...mentionOf(text, agentId) });
  if (!posted.ok) throw new Error(posted.error.code);
  const queued = await queueRuns(deps, owner, { roomId, triggerSeq: posted.value.event.seq, agentIds: [agentId] });

  expect(added.ok && added.value.event.type).toBe("member.added");
  expect(queued).toHaveLength(1);
});
