import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { holdingRoom, startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { testWorker } from "../../testing/worker.ts";
import { addRoomMember, createRoom, listRoomEvents } from "../rooms/index.ts";
import { changeWorkspaceRole } from "./change-workspace-role.ts";
import { createCollection } from "./create-collection.ts";
import { entryAccess } from "./entry-requirement.ts";
import { grantAccess } from "./grant-access.ts";
import { linkCollection } from "./link-collection.ts";
import { listCollections } from "./list-collections.ts";
import { listLinkableCollections } from "./list-linkable-collections.ts";
import { listRoomCollections } from "./list-room-collections.ts";
import { removeCollection } from "./remove-collection.ts";
import { renameCollection } from "./rename-collection.ts";
import { unlinkCollection } from "./unlink-collection.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

let eventCounter = 0;
const nextEventId = () => {
  eventCounter += 1;
  return `0199e5c2-7f3a-7b4c-8d5e-${eventCounter.toString().padStart(12, "0")}`;
};

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const cal = { subject: "google-cal", email: "cal@acme.test", name: "Cal" };

const codeOf = (result: { ok: boolean; error?: { code: string } }) => (result.ok ? "ok" : result.error?.code);

/**
 * Ada owns the workspace and made the Collection Sales playbook; Bea, a member of the workspace, is the admin of
 * Launch, and Cal an ordinary member of it, with a grant to Sales playbook: since #301 a Collection is linked only
 * when every active member of the Room reads it (room-permissions.int.test.ts covers the refusal).
 */
async function scenario(deps: TestDeps) {
  const owner = await ownerOfNewWorkspace(deps, ada);
  const admin = await personIn(deps, owner.auth.workspaceId, bea, "member");
  const member = await personIn(deps, owner.auth.workspaceId, cal, "member");
  const room = await createRoom(deps, admin.auth, { name: "Launch" });
  if (!room.ok) throw new Error(room.error.code);
  const added = await addRoomMember(
    deps,
    admin.auth,
    {
      roomId: room.value.id,
      eventId: nextEventId(),
      userId: member.auth.userId,
    },
    entryAccess,
  );
  if (!added.ok) throw new Error(added.error.code);
  const created = await createCollection(deps, owner.auth, { name: "Sales playbook", items: [] });
  if (!created.ok) throw new Error(created.error.code);
  await grant(deps, owner.auth, created.value.id, member.auth);
  return {
    ada: owner.auth,
    bea: admin.auth,
    cal: member.auth,
    roomId: room.value.id,
    collectionId: created.value.id,
  };
}

async function grant(deps: TestDeps, owner: AuthContext, collectionId: string, person: AuthContext) {
  const granted = await grantAccess(deps, owner, { collectionId, userId: person.userId });
  if (!granted.ok) throw new Error(granted.error.code);
}

const link = (deps: TestDeps, actor: AuthContext, roomId: string, collectionId: string, eventId = nextEventId()) =>
  linkCollection(deps, actor, { roomId, eventId, collectionId });

async function collectionsSeenBy(deps: TestDeps, viewer: AuthContext, roomId: string) {
  const listed = await listRoomCollections(deps, viewer, roomId);
  if (!listed.ok) throw new Error(listed.error.code);
  return listed.value.map((linked) => linked.name);
}

async function lastEvent(deps: TestDeps, viewer: AuthContext, roomId: string) {
  const page = await listRoomEvents(deps, viewer, { roomId, limit: 50 });
  if (!page.ok) throw new Error(page.error.code);
  const event = page.value.events.at(-1);
  return event && { type: event.type, payload: event.payload, author: "id" in event.author && event.author.id };
}

// fails if: an admin with a grant cannot link, the Room does not list the Collection, or the log has no event of it
it("an admin with a grant links a Collection; the Room lists it and the log records collection.added", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, roomId, collectionId } = await scenario(deps);
  await grant(deps, ada, collectionId, bea);

  expect(codeOf(await link(deps, bea, roomId, collectionId))).toBe("ok");

  expect(await collectionsSeenBy(deps, cal, roomId)).toEqual(["Sales playbook"]);
  expect(await lastEvent(deps, cal, roomId)).toEqual({
    type: "collection.added",
    payload: { collectionId, name: "Sales playbook", permissionsVersion: 1 },
    author: bea.userId,
  });
});

// fails if: a Collection a Room uses can be removed, the refusal does not say how many Rooms use it, or the removal is
// still refused once it is unlinked
it("removing a Collection linked to two Rooms is refused with the number of Rooms; once unlinked, it is removed", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId, collectionId } = await scenario(deps);
  await grant(deps, ada, collectionId, bea);
  const other = await createRoom(deps, bea, { name: "Pricing" });
  if (!other.ok) throw new Error(other.error.code);
  expect(codeOf(await link(deps, bea, roomId, collectionId))).toBe("ok");
  expect(codeOf(await link(deps, bea, other.value.id, collectionId))).toBe("ok");

  expect(await removeCollection(deps, ada, collectionId)).toEqual({
    ok: false,
    error: { code: "collection_in_use", roomCount: 2, agentCount: 0 },
  });
  expect((await listCollections(deps, ada)).collections.map((listed) => listed.name)).toEqual([
    "Company",
    "Sales playbook",
  ]);

  for (const room of [roomId, other.value.id]) {
    expect(codeOf(await unlinkCollection(deps, bea, { roomId: room, eventId: nextEventId(), collectionId }))).toBe(
      "ok",
    );
  }
  expect(await removeCollection(deps, ada, collectionId)).toEqual({ ok: true, value: undefined });
  expect((await listCollections(deps, ada)).collections.map((listed) => listed.name)).toEqual(["Company"]);
});

// fails if: an admin links a Collection they hold no grant to, or a member who is not an admin links one, or a refusal
// still writes the link or an event
it("an admin without a grant and a member who is not an admin are refused, and nothing is written", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, roomId, collectionId } = await scenario(deps);
  await grant(deps, ada, collectionId, cal);
  const before = await lastEvent(deps, cal, roomId);

  expect(codeOf(await link(deps, bea, roomId, collectionId))).toBe("collection_not_found");
  expect(codeOf(await link(deps, cal, roomId, collectionId))).toBe("not_room_admin");

  expect(await collectionsSeenBy(deps, cal, roomId)).toEqual([]);
  expect(await lastEvent(deps, cal, roomId)).toEqual(before);
  const refused = deps.logger.lines.filter((line) => line.msg === "room collection change refused");
  expect(refused.map((line) => [line.reason, line.collectionId, line.roomId])).toEqual([
    ["collection_not_found", `collection_${collectionId}`, `room_${roomId}`],
    ["not_room_admin", `collection_${collectionId}`, `room_${roomId}`],
  ]);
});

// fails if: an Owner who is not an admin of the Room links a Collection, or one who is an admin needs a grant
it("an Owner links any Collection to a Room they are an admin of, and none to one they are not", async () => {
  const deps = makeTestDeps();
  const { ada, roomId, collectionId } = await scenario(deps);
  const own = await createRoom(deps, ada, { name: "Board" });
  if (!own.ok) throw new Error(own.error.code);

  expect(codeOf(await link(deps, ada, roomId, collectionId))).toBe("not_room_admin");
  expect(codeOf(await link(deps, ada, own.value.id, collectionId))).toBe("ok");
});

// fails if: the link decides with the role the session was opened with, not the one the person has now (ADR-0026)
it("an Owner demoted after the session opened, without a grant, cannot link a Collection", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, collectionId } = await scenario(deps);
  const own = await createRoom(deps, ada, { name: "Board" });
  if (!own.ok) throw new Error(own.error.code);
  const added = await addRoomMember(
    deps,
    ada,
    { roomId: own.value.id, eventId: nextEventId(), userId: cal.userId },
    entryAccess,
  );
  if (!added.ok) throw new Error(added.error.code);
  const before = await lastEvent(deps, cal, own.value.id);
  expect(codeOf(await changeWorkspaceRole(deps, ada, { userId: bea.userId, role: "owner" }))).toBe("ok");
  expect(codeOf(await changeWorkspaceRole(deps, bea, { userId: ada.userId, role: "member" }))).toBe("ok");

  // `ada` still says "owner": the AuthContext of the session opened before the demotion.
  expect(codeOf(await link(deps, ada, own.value.id, collectionId))).toBe("collection_not_found");

  expect(await collectionsSeenBy(deps, cal, own.value.id)).toEqual([]);
  expect(await lastEvent(deps, cal, own.value.id)).toEqual(before);
});

// fails if: resending the same eventId writes a second link or event, or linking again with a new one is not refused
it("resending the same eventId returns the stored event; linking again with a new one is refused", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, roomId, collectionId } = await scenario(deps);
  await grant(deps, ada, collectionId, bea);
  const eventId = nextEventId();

  const first = await link(deps, bea, roomId, collectionId, eventId);
  const resent = await link(deps, bea, roomId, collectionId, eventId);
  if (!first.ok || !resent.ok) throw new Error("the link was refused");
  expect([first.value.resent, resent.value.resent]).toEqual([false, true]);
  expect(resent.value.event.seq).toBe(first.value.event.seq);
  expect(codeOf(await link(deps, bea, roomId, collectionId))).toBe("collection_already_in_room");

  const page = await listRoomEvents(deps, cal, { roomId, limit: 50 });
  if (!page.ok) throw new Error(page.error.code);
  expect(page.value.events.filter((event) => event.type === "collection.added")).toHaveLength(1);
  expect(await collectionsSeenBy(deps, cal, roomId)).toEqual(["Sales playbook"]);
});

// fails if: simultaneous sends of the same eventId write more than one link or event
it("five simultaneous sends of the same eventId leave one link and one event", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, roomId, collectionId } = await scenario(deps);
  await grant(deps, ada, collectionId, bea);
  const eventId = nextEventId();

  const results = await Promise.all(Array.from({ length: 5 }, () => link(deps, bea, roomId, collectionId, eventId)));

  expect(results.map(codeOf)).toEqual(["ok", "ok", "ok", "ok", "ok"]);
  expect(results.filter((result) => result.ok && !result.value.resent)).toHaveLength(1);
  const page = await listRoomEvents(deps, cal, { roomId, limit: 50 });
  if (!page.ok) throw new Error(page.error.code);
  expect(page.value.events.filter((event) => event.type === "collection.added")).toHaveLength(1);
});

// fails if: unlinking writes no collection.removed, the Room keeps listing the Collection, or a member who is not an
// admin unlinks it
it("an admin unlinks a Collection: the log records collection.removed and the Room no longer lists it", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, roomId, collectionId } = await scenario(deps);
  await grant(deps, ada, collectionId, bea);
  await link(deps, bea, roomId, collectionId);
  const unlink = (actor: AuthContext) =>
    unlinkCollection(deps, actor, { roomId, eventId: nextEventId(), collectionId });

  expect(codeOf(await unlink(cal))).toBe("not_room_admin");
  expect(codeOf(await unlink(bea))).toBe("ok");

  expect(await collectionsSeenBy(deps, cal, roomId)).toEqual([]);
  expect(await lastEvent(deps, cal, roomId)).toEqual({
    type: "collection.removed",
    payload: { collectionId, name: "Sales playbook", permissionsVersion: 2 },
    author: bea.userId,
  });
  expect(codeOf(await unlink(bea))).toBe("collection_not_in_room");
});

// fails if: a person who does not read the Room, or one of another workspace, gets its Collections, or links to it a
// Collection of another workspace
it("whoever does not read the Room gets room_not_found, and another workspace's Collection is not found", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId, collectionId } = await scenario(deps);
  await grant(deps, ada, collectionId, bea);
  await link(deps, bea, roomId, collectionId);
  const outsider = await personIn(
    deps,
    ada.workspaceId,
    { subject: "google-dan", email: "dan@acme.test", name: "Dan" },
    "member",
  );
  const other = await ownerOfNewWorkspace(
    deps,
    { subject: "google-zed", email: "zed@globex.test", name: "Zed" },
    "Globex",
  );
  const otherRoom = await createRoom(deps, other.auth, { name: "Elsewhere" });
  if (!otherRoom.ok) throw new Error(otherRoom.error.code);

  expect(codeOf(await listRoomCollections(deps, outsider.auth, roomId))).toBe("room_not_found");
  expect(codeOf(await listRoomCollections(deps, other.auth, roomId))).toBe("room_not_found");
  expect(codeOf(await link(deps, other.auth, roomId, collectionId))).toBe("room_not_found");
  expect(codeOf(await link(deps, other.auth, otherRoom.value.id, collectionId))).toBe("collection_not_found");
  // An Owner reads every Room of the workspace, so they see its Collections without being a member (#21).
  expect(await collectionsSeenBy(deps, ada, roomId)).toEqual(["Sales playbook"]);
});

// fails if: a link and a removal of the same Collection at the same time leave a removed Collection linked to a Room
it("a link and a removal at the same time end with either the link refused or the removal refused", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, roomId } = await scenario(deps);
  const outcomes = new Set<string>();

  for (let i = 0; i < 10; i += 1) {
    const created = await createCollection(deps, ada, { name: `Race ${i}`, items: [] });
    if (!created.ok) throw new Error(created.error.code);
    const collectionId = created.value.id;
    await grant(deps, ada, collectionId, bea);
    await grant(deps, ada, collectionId, cal);
    const [linked, removed] = await Promise.all([
      link(deps, bea, roomId, collectionId),
      removeCollection(deps, ada, collectionId),
    ]);
    outcomes.add(`${codeOf(linked)}/${codeOf(removed)}`);
  }

  expect([...outcomes].every((o) => o === "ok/collection_in_use" || o === "collection_not_found/ok")).toBe(true);
  const listed = await listRoomCollections(deps, bea, roomId);
  if (!listed.ok) throw new Error(listed.error.code);
  const active = new Set((await listCollections(deps, ada)).collections.map((listed) => listed.id));
  expect(listed.value.filter((linked) => !active.has(linked.collectionId))).toEqual([]);
});

// fails if: a link reads the Collection without waiting for a removal in progress, and links a Collection removed
// under it
it("a link waits for a removal in progress of the Collection, and is then refused", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId, collectionId } = await scenario(deps);
  await grant(deps, ada, collectionId, bea);
  // The removal in progress: the Collection's row locked and marked removed, not committed yet.
  const remover = await testWorker().db.$client.connect();
  try {
    await remover.query("begin");
    await remover.query("select id from collection where id = $1 for update", [collectionId]);
    await remover.query("update collection set status = 'removed', removed_at = now() where id = $1", [collectionId]);
    const { pending } = await startAndWait(1, () => link(deps, bea, roomId, collectionId));
    await remover.query("commit");

    expect(codeOf(await pending)).toBe("collection_not_found");
  } finally {
    remover.release();
  }
  expect(await collectionsSeenBy(deps, bea, roomId)).toEqual([]);
});

// fails if: the admin is offered a Collection they do not see or one already linked, or a member who is not an admin,
// or a person outside the Room, gets the list
it("an admin is offered the Collections they see that the Room does not use yet; nobody else gets the list", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, roomId, collectionId } = await scenario(deps);
  const names = async (actor: AuthContext) => {
    const listed = await listLinkableCollections(deps, actor, roomId);
    return listed.ok ? listed.value.map((record) => record.name) : listed.error.code;
  };
  for (const name of ["Pricing", "Hiring"]) {
    const created = await createCollection(deps, ada, { name, items: [] });
    if (!created.ok) throw new Error(created.error.code);
    if (name === "Pricing") await grant(deps, ada, created.value.id, bea);
  }
  await grant(deps, ada, collectionId, bea);
  await link(deps, bea, roomId, collectionId);
  const other = await ownerOfNewWorkspace(
    deps,
    { subject: "google-zed", email: "zed@globex.test", name: "Zed" },
    "Globex",
  );

  expect(await names(bea)).toEqual(["Company", "Pricing"]);
  expect(await names(cal)).toBe("not_room_admin");
  expect(await names(other.auth)).toBe("room_not_found");
});

// fails if: the link reads the Collection's name before its locks, and the event records a name renamed meanwhile
it("a link waiting for the Room while the Collection is renamed records the new name in collection.added", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, roomId, collectionId } = await scenario(deps);
  await grant(deps, ada, collectionId, bea);

  // The link waits for the Room's row, past its reads before the locks, while the rename commits.
  const { pending } = await holdingRoom(roomId, async () => {
    const started = await startAndWait(1, () => link(deps, bea, roomId, collectionId));
    expect(codeOf(await renameCollection(deps, ada, collectionId, "Updated playbook"))).toBe("ok");
    return started;
  });

  expect(codeOf(await pending)).toBe("ok");
  expect(await collectionsSeenBy(deps, cal, roomId)).toEqual(["Updated playbook"]);
  expect(await lastEvent(deps, cal, roomId)).toEqual({
    type: "collection.added",
    payload: { collectionId, name: "Updated playbook", permissionsVersion: 1 },
    author: bea.userId,
  });
});

// fails if: the unlink reads the Collection's name before its locks, and the event records a name renamed meanwhile
it("an unlink waiting for the Room while the Collection is renamed records the new name in collection.removed", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, roomId, collectionId } = await scenario(deps);
  await grant(deps, ada, collectionId, bea);
  expect(codeOf(await link(deps, bea, roomId, collectionId))).toBe("ok");

  const { pending } = await holdingRoom(roomId, async () => {
    const started = await startAndWait(1, () =>
      unlinkCollection(deps, bea, { roomId, eventId: nextEventId(), collectionId }),
    );
    expect(codeOf(await renameCollection(deps, ada, collectionId, "Updated playbook"))).toBe("ok");
    return started;
  });

  expect(codeOf(await pending)).toBe("ok");
  expect(await lastEvent(deps, cal, roomId)).toEqual({
    type: "collection.removed",
    payload: { collectionId, name: "Updated playbook", permissionsVersion: 2 },
    author: bea.userId,
  });
});
