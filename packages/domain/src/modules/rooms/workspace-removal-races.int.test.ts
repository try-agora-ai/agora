import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { joinRoom } from "../../testing/join-room.ts";
import { holdingRoom, startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { entryAccess } from "../library/index.ts";
import { addRoomMember } from "./add-room-member.ts";
import { createRoom } from "./create-room.ts";
import { getRoom } from "./get-room.ts";
import { listRoomEvents } from "./list-room-events.ts";
import { listRooms } from "./list-rooms.ts";
import { removeFromWorkspace } from "./remove-from-workspace.ts";

// Races between taking a person out of the workspace and putting them in a Room (#146, review of #132).

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };

let eventCounter = 0;
const nextEventId = () => {
  eventCounter += 1;
  return `0199e5c2-7f3a-7b4c-8d5e-${eventCounter.toString().padStart(12, "0")}`;
};

async function newRoom(deps: TestDeps, auth: AuthContext, name: string): Promise<string> {
  const room = await createRoom(deps, auth, { name });
  if (!room.ok) throw new Error(room.error.code);
  return room.value.id;
}

/** The Room's members as `name:role` and its member events as `type:name`, as `reader` sees them. */
async function roomAsSeenBy(deps: TestDeps, reader: AuthContext, roomId: string) {
  const room = await getRoom(deps, reader, roomId);
  const log = await listRoomEvents(deps, reader, { roomId, limit: 50 });
  if (!room.ok || !log.ok) return "room_not_found";
  return {
    members: room.value.members.map((member) => `${member.name}:${member.role}`),
    events: log.value.events.map((event) =>
      event.type === "message.posted" ? event.type : `${event.type}:${"name" in event.payload && event.payload.name}`,
    ),
  };
}

// fails if: adding a person to a Room reads that they belong to the workspace before waiting for the Room, so a
// removal that commits during the wait leaves a removed person as an active member (review of #132)
it("an addition waiting for the Room while the person is removed: the removal takes them out of that Room too", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");
  const roomId = await newRoom(deps, owner.auth, "Planning");

  const [adding, removing] = await holdingRoom(roomId, async () => {
    const { pending: adding } = await startAndWait(1, () =>
      addRoomMember(deps, owner.auth, { roomId, eventId: nextEventId(), userId: member.auth.userId }, entryAccess),
    );
    const { pending: removing } = await startAndWait(2, () =>
      removeFromWorkspace(deps, owner.auth, { userId: member.auth.userId }),
    );
    return [adding, removing];
  });

  expect(await removing).toEqual({ ok: true, value: null });
  expect((await adding).ok).toBe(true);
  // Read through the person's own list: a Room member who is no longer in the workspace has no name to show.
  expect(await listRooms(deps, member.auth)).toEqual([]);
  expect(await roomAsSeenBy(deps, owner.auth, roomId)).toEqual({
    members: ["Ada:admin"],
    events: ["member.added:Grace", "member.removed:Grace"],
  });
});

// fails if: an addition reads the person's workspace membership outside its transaction, or without waiting for a
// removal in progress, so a person being removed ends as an active member of a Room the removal never saw (#146)
it("a removal holding the workspace while the person is added to a Room: the addition is refused", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");
  const theirs = await newRoom(deps, owner.auth, "Planning");
  await joinRoom(deps, member.headers, theirs);
  const other = await newRoom(deps, owner.auth, "Launch");

  // The removal waits at the person's Room, holding the workspace and with the list of their Rooms already read.
  const [removing, adding] = await holdingRoom(theirs, async () => {
    const { pending: removing } = await startAndWait(1, () =>
      removeFromWorkspace(deps, owner.auth, { userId: member.auth.userId }),
    );
    const { pending: adding } = await startAndWait(2, () =>
      addRoomMember(
        deps,
        owner.auth,
        { roomId: other, eventId: nextEventId(), userId: member.auth.userId },
        entryAccess,
      ),
    );
    return [removing, adding];
  });

  expect(await removing).toEqual({ ok: true, value: null });
  expect(await adding).toEqual({ ok: false, error: { code: "person_not_found" } });
  expect(await listRooms(deps, member.auth)).toEqual([]);
  expect(await roomAsSeenBy(deps, owner.auth, other)).toEqual({ members: ["Ada:admin"], events: [] });
});

// fails if: creating a Room trusts the creator's session read before the transaction, so a person being removed
// ends as the admin of a Room the removal never saw (#146)
it("a removal holding the workspace while the person creates a Room: the creation is refused", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");
  const theirs = await newRoom(deps, owner.auth, "Planning");
  await joinRoom(deps, member.headers, theirs);

  const [removing, creating] = await holdingRoom(theirs, async () => {
    const { pending: removing } = await startAndWait(1, () =>
      removeFromWorkspace(deps, owner.auth, { userId: member.auth.userId }),
    );
    const { pending: creating } = await startAndWait(2, () => createRoom(deps, member.auth, { name: "Late" }));
    return [removing, creating];
  });

  expect(await removing).toEqual({ ok: true, value: null });
  expect(await creating).toEqual({ ok: false, error: { code: "not_in_workspace" } });
  expect(await listRooms(deps, member.auth)).toEqual([]);
});
