import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { testWorker } from "../../testing/worker.ts";
import { addRoomMember, createRoom, listRoomEvents, listRooms } from "../rooms/index.ts";
import { createCollection } from "./create-collection.ts";
import { entryAccess } from "./entry-requirement.ts";
import { grantAccess } from "./grant-access.ts";
import { linkCollection } from "./link-collection.ts";
import { reconcileRoomAccess } from "./reconcile-room-access.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

const codeOf = (result: { ok: boolean; error?: { code: string } }) => (result.ok ? "ok" : result.error?.code);

async function grant(deps: TestDeps, owner: AuthContext, collectionId: string, person: AuthContext) {
  const granted = await grantAccess(deps, owner, { collectionId, userId: person.userId });
  if (!granted.ok) throw new Error(granted.error.code);
}

/**
 * The leak accepted in epic 2 (D14), as its data left it: the grant was revoked before #304, so the member is still
 * active in the Room that links the Collection. The revoke is written directly, as the code of then did it.
 */
async function revokedBefore304(collectionId: string, person: AuthContext, owner: AuthContext) {
  await testWorker().db.$client.query(
    `update collection_grant set status = 'revoked', revoked_by = $3, revoked_at = now()
     where collection_id = $1 and user_id = $2 and status = 'active'`,
    [collectionId, person.userId, owner.userId],
  );
}

/** A workspace of `owner` with Launch, where `member` holds no grant to the linked Sales playbook any more. */
async function d14(deps: TestDeps, owner: { subject: string; email: string; name: string }, member: typeof owner) {
  const ada = await ownerOfNewWorkspace(deps, owner, `${owner.name}'s`);
  const cal = await personIn(deps, ada.auth.workspaceId, member, "member");
  const created = await createCollection(deps, ada.auth, { name: "Sales playbook", items: [] });
  if (!created.ok) throw new Error(created.error.code);
  await grant(deps, ada.auth, created.value.id, cal.auth);
  const room = await createRoom(deps, ada.auth, { name: "Launch" });
  if (!room.ok) throw new Error(room.error.code);
  const added = await addRoomMember(
    deps,
    ada.auth,
    { roomId: room.value.id, eventId: randomUUID(), userId: cal.auth.userId },
    entryAccess,
  );
  if (!added.ok) throw new Error(added.error.code);
  const linked = await linkCollection(deps, ada.auth, {
    roomId: room.value.id,
    eventId: randomUUID(),
    collectionId: created.value.id,
  });
  if (!linked.ok) throw new Error(linked.error.code);
  await revokedBefore304(created.value.id, cal.auth, ada.auth);
  return { ada: ada.auth, cal: cal.auth, roomId: room.value.id, collectionId: created.value.id };
}

// fails if: the reconciliation leaves the member of the D14 Room active without a grant, writes no member.suspended
// by the system, touches the Owner, or suspends anyone again, or counts anyone, on a second run
it("the reconciliation suspends the member without a grant in the D14 Room, and a second run suspends nobody", async () => {
  const deps = makeTestDeps();
  const { ada, cal, roomId, collectionId } = await d14(
    deps,
    { subject: "google-ada", email: "ada@acme.test", name: "Ada" },
    { subject: "google-cal", email: "cal@acme.test", name: "Cal" },
  );
  expect(codeOf(await listRoomEvents(deps, cal, { roomId, limit: 50 }))).toBe("ok");

  expect(await reconcileRoomAccess(deps)).toEqual({ suspended: 1 });

  expect(codeOf(await listRoomEvents(deps, cal, { roomId, limit: 50 }))).toBe("room_not_found");
  const page = await listRoomEvents(deps, ada, { roomId, limit: 50 });
  if (!page.ok) throw new Error(page.error.code);
  expect(page.value.events.at(-1)).toMatchObject({
    type: "member.suspended",
    author: { type: "system" },
    payload: { userId: cal.userId, name: "Cal", collections: [{ collectionId, name: "Sales playbook" }] },
  });
  expect((await listRooms(deps, cal)).map((room) => [room.name, room.suspended])).toEqual([["Launch", true]]);

  expect(await reconcileRoomAccess(deps)).toEqual({ suspended: 0 });
  const again = await listRoomEvents(deps, ada, { roomId, limit: 50 });
  if (!again.ok) throw new Error(again.error.code);
  expect(again.value.events.filter((event) => event.type === "member.suspended")).toHaveLength(1);
});

// fails if: the reconciliation of one workspace's Room writes in another's, or misses a workspace
it("the reconciliation suspends in each workspace only its own members, in its own Rooms", async () => {
  const deps = makeTestDeps();
  const one = await d14(
    deps,
    { subject: "google-ada", email: "ada@acme.test", name: "Ada" },
    { subject: "google-cal", email: "cal@acme.test", name: "Cal" },
  );
  const other = await d14(
    deps,
    { subject: "google-zed", email: "zed@other.test", name: "Zed" },
    { subject: "google-yan", email: "yan@other.test", name: "Yan" },
  );

  expect(await reconcileRoomAccess(deps)).toEqual({ suspended: 2 });

  for (const { ada, cal, roomId } of [one, other]) {
    const page = await listRoomEvents(deps, ada, { roomId, limit: 50 });
    if (!page.ok) throw new Error(page.error.code);
    const suspended = page.value.events.flatMap((event) =>
      event.type === "member.suspended" ? [event.payload.userId] : [],
    );
    expect(suspended).toEqual([cal.userId]);
  }
});
