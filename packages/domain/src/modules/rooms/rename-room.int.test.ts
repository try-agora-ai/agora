import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { holdingRoom, startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { entryAccess } from "../library/index.ts";
import { addRoomMember } from "./add-room-member.ts";
import { changeMemberRole } from "./change-member-role.ts";
import { getRoom } from "./get-room.ts";
import { listRoomEvents } from "./list-room-events.ts";
import { listRooms } from "./list-rooms.ts";
import { postMessage } from "./post-message.ts";
import { removeRoomMember } from "./remove-room-member.ts";
import { renameRoom } from "./rename-room.ts";

// Renaming a Room (#115, item 4): its admin renames it, the default Room included, and the Room's log says so.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

let eventCounter = 0;
const nextEventId = () => {
  eventCounter += 1;
  return `0199e5c2-7f3a-7b4c-8d5f-${eventCounter.toString().padStart(12, "0")}`;
};

/** Ada's workspace, with Bea as a member of its default Room; returns both and the default Room's id. */
async function scenario(deps: TestDeps) {
  const owner = await ownerOfNewWorkspace(deps, ada);
  const [general] = await listRooms(deps, owner.auth);
  if (!general) throw new Error("the workspace has no default Room");
  const member = await personIn(deps, owner.auth.workspaceId, bea, "member");
  const added = await addRoomMember(
    deps,
    owner.auth,
    {
      roomId: general.id,
      eventId: nextEventId(),
      userId: member.auth.userId,
    },
    entryAccess,
  );
  if (!added.ok) throw new Error(added.error.code);
  return { ada: owner.auth, bea: member.auth, roomId: general.id };
}

/** The Room's name in its detail and in the list, and its rename events as `type:name`, as `reader` sees them. */
async function renamesSeenBy(deps: TestDeps, reader: AuthContext, roomId: string) {
  const room = await getRoom(deps, reader, roomId);
  const log = await listRoomEvents(deps, reader, { roomId, limit: 50 });
  if (!room.ok || !log.ok) return "room_not_found";
  return {
    name: room.value.name,
    listed: (await listRooms(deps, reader)).find((listed) => listed.id === roomId)?.name,
    renames: log.value.events.flatMap((event) =>
      event.type === "room.renamed"
        ? [`${event.type}:${event.payload.name}:${"id" in event.author && event.author.id}`]
        : [],
    ),
  };
}

// fails if: an admin cannot rename the default Room, the name does not change everywhere, or the log does not say so
it("an admin renames the default Room, and every member reads the new name and the rename in the log", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId } = await scenario(deps);

  const renamed = await renameRoom(deps, ada, { roomId, eventId: nextEventId(), name: "  Acme team  " });

  expect(renamed.ok).toBe(true);
  const expected = { name: "Acme team", listed: "Acme team", renames: [`room.renamed:Acme team:${ada.userId}`] };
  expect(await renamesSeenBy(deps, ada, roomId)).toEqual(expected);
  expect(await renamesSeenBy(deps, bea, roomId)).toEqual(expected);
});

// fails if: a member who is not an admin renames the Room
it("a member who is not an admin of the Room cannot rename it", async () => {
  const deps = makeTestDeps();
  const { bea, roomId } = await scenario(deps);

  const renamed = await renameRoom(deps, bea, { roomId, eventId: nextEventId(), name: "Bea's Room" });

  expect(renamed).toEqual({ ok: false, error: { code: "not_room_admin" } });
  expect(await renamesSeenBy(deps, bea, roomId)).toEqual({ name: "General", listed: "General", renames: [] });
});

// fails if: a person of another workspace renames the Room, or learns that it exists
it("a person of another workspace gets not found for the Room, and its name stays", async () => {
  const deps = makeTestDeps();
  const { ada, roomId } = await scenario(deps);
  const outsider = await ownerOfNewWorkspace(deps, linus, "Globex");

  const renamed = await renameRoom(deps, outsider.auth, { roomId, eventId: nextEventId(), name: "Taken over" });

  expect(renamed).toEqual({ ok: false, error: { code: "room_not_found" } });
  expect(await renamesSeenBy(deps, ada, roomId)).toEqual({ name: "General", listed: "General", renames: [] });
});

// fails if: an empty or too long name is accepted
it.each([
  { name: "   ", code: "room_name_required" },
  { name: "x".repeat(81), code: "room_name_too_long" },
])("renaming to $code is refused", async ({ name, code }) => {
  const deps = makeTestDeps();
  const { ada, roomId } = await scenario(deps);

  const renamed = await renameRoom(deps, ada, { roomId, eventId: nextEventId(), name });

  expect(renamed).toEqual({ ok: false, error: { code } });
  expect(await renamesSeenBy(deps, ada, roomId)).toEqual({ name: "General", listed: "General", renames: [] });
});

// fails if: sending the same rename again writes a second event
it("sending the same rename again returns the stored event and writes nothing new", async () => {
  const deps = makeTestDeps();
  const { ada, roomId } = await scenario(deps);
  const eventId = nextEventId();

  const first = await renameRoom(deps, ada, { roomId, eventId, name: "Acme team" });
  const again = await renameRoom(deps, ada, { roomId, eventId, name: "Acme team" });

  expect(first.ok && first.value.resent).toBe(false);
  expect(again.ok && again.value.resent).toBe(true);
  expect(await renamesSeenBy(deps, ada, roomId)).toEqual({
    name: "Acme team",
    listed: "Acme team",
    renames: [`room.renamed:Acme team:${ada.userId}`],
  });
});

// fails if: renaming a Room to the name it has writes an event that changes nothing
it("renaming a Room to the name it already has is refused", async () => {
  const deps = makeTestDeps();
  const { ada, roomId } = await scenario(deps);

  const renamed = await renameRoom(deps, ada, { roomId, eventId: nextEventId(), name: " General " });

  expect(renamed).toEqual({ ok: false, error: { code: "room_name_unchanged" } });
  expect(await renamesSeenBy(deps, ada, roomId)).toEqual({ name: "General", listed: "General", renames: [] });
});

// fails if: a resend of an eventId the Room has answers before checking that the person may still rename it
it("a person who left the Room gets not found for a rename with the eventId of one of its messages", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId } = await scenario(deps);
  const eventId = nextEventId();
  const posted = await postMessage(deps, bea, { roomId, eventId, text: "secret plan" });
  if (!posted.ok) throw new Error(posted.error.code);
  const left = await removeRoomMember(deps, bea, { roomId, eventId: nextEventId(), userId: bea.userId });
  if (!left.ok) throw new Error(left.error.code);

  const renamed = await renameRoom(deps, bea, { roomId, eventId, name: "Bea's Room" });

  expect(renamed).toEqual({ ok: false, error: { code: "room_not_found" } });
  expect(await renamesSeenBy(deps, ada, roomId)).toEqual({ name: "General", listed: "General", renames: [] });
});

// fails if: a resend of an eventId the Room has answers before checking that the person is an admin
it("a member who is not an admin gets not_room_admin for a rename with the eventId of a message", async () => {
  const deps = makeTestDeps();
  const { bea, roomId } = await scenario(deps);
  const eventId = nextEventId();
  const posted = await postMessage(deps, bea, { roomId, eventId, text: "hello" });
  if (!posted.ok) throw new Error(posted.error.code);

  const renamed = await renameRoom(deps, bea, { roomId, eventId, name: "Bea's Room" });

  expect(renamed).toEqual({ ok: false, error: { code: "not_room_admin" } });
});

// fails if: who may rename is read before the Room's lock, so an admin removed while the rename waits still renames
it("an admin removed while their rename waits for the Room's lock gets not found, and the name stays", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId } = await scenario(deps);
  const promoted = await changeMemberRole(deps, ada, {
    roomId,
    eventId: nextEventId(),
    userId: bea.userId,
    role: "admin",
  });
  if (!promoted.ok) throw new Error(promoted.error.code);

  // Postgres hands the Room's row over in the order of arrival: the removal commits before the rename reads anything.
  const [removing, renaming] = await holdingRoom(roomId, async () => {
    const { pending: removing } = await startAndWait(1, () =>
      removeRoomMember(deps, ada, { roomId, eventId: nextEventId(), userId: bea.userId }),
    );
    const { pending: renaming } = await startAndWait(2, () =>
      renameRoom(deps, bea, { roomId, eventId: nextEventId(), name: "Bea's Room" }),
    );
    return [removing, renaming];
  });

  expect((await removing).ok).toBe(true);
  expect(await renaming).toEqual({ ok: false, error: { code: "room_not_found" } });
  expect(await renamesSeenBy(deps, ada, roomId)).toEqual({ name: "General", listed: "General", renames: [] });
});
