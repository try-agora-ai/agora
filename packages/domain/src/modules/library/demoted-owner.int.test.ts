import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { holdingWorkspace, startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { addRoomMember, createRoom, listRoomEvents } from "../rooms/index.ts";
import { changeWorkspaceRole } from "./change-workspace-role.ts";
import { createCollection } from "./create-collection.ts";
import { entryAccess } from "./entry-requirement.ts";
import { grantAccess } from "./grant-access.ts";
import { linkCollection } from "./link-collection.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const cal = { subject: "google-cal", email: "cal@globex.test", name: "Cal" };
const dan = { subject: "google-dan", email: "dan@globex.test", name: "Dan" };

const codeOf = (result: { ok: boolean; error?: { code: string } }) => (result.ok ? "ok" : result.error?.code);

/**
 * #306: Ada and Bea own the workspace. Ada made the Collection Sales playbook and the Room Launch, linked to it, with
 * Bea in it. Bea holds no grant: as an Owner, she reads every Collection by role (ADR-0045).
 */
async function scenario(deps: TestDeps, people = { first: ada, second: bea }) {
  const owner = await ownerOfNewWorkspace(deps, people.first);
  const other = await personIn(deps, owner.auth.workspaceId, people.second, "owner");
  const created = await createCollection(deps, owner.auth, { name: "Sales playbook", items: [] });
  if (!created.ok) throw new Error(created.error.code);
  const room = await createRoom(deps, owner.auth, { name: "Launch" });
  if (!room.ok) throw new Error(room.error.code);
  const roomId = room.value.id;
  const added = await addRoomMember(
    deps,
    owner.auth,
    { roomId, eventId: randomUUID(), userId: other.auth.userId },
    entryAccess,
  );
  if (!added.ok) throw new Error(added.error.code);
  const collectionId = created.value.id;
  const linked = await linkCollection(deps, owner.auth, { roomId, eventId: randomUUID(), collectionId });
  if (!linked.ok) throw new Error(linked.error.code);
  return { ada: owner.auth, bea: other.auth, roomId, collectionId };
}

async function demote(deps: TestDeps, by: AuthContext, person: AuthContext, role: "manager" | "member" = "member") {
  const changed = await changeWorkspaceRole(deps, by, { userId: person.userId, role });
  if (!changed.ok) throw new Error(changed.error.code);
}

// fails if: an Owner demoted to member goes on reading a Room that asks a Collection they hold no grant to (#3, P13)
it("an Owner demoted without a grant stops reading the Room", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId } = await scenario(deps);
  expect(codeOf(await listRoomEvents(deps, bea, { roomId, limit: 50 }))).toBe("ok");

  await demote(deps, ada, bea);

  expect(codeOf(await listRoomEvents(deps, bea, { roomId, limit: 50 }))).toBe("room_not_found");
});

const accessLines = async (deps: TestDeps, viewer: AuthContext, roomId: string) => {
  const page = await listRoomEvents(deps, viewer, { roomId, limit: 50 });
  if (!page.ok) throw new Error(page.error.code);
  return page.value.events.flatMap((event) =>
    event.type === "member.suspended" || event.type === "member.reinstated"
      ? [{ type: event.type, author: event.author, payload: event.payload }]
      : [],
  );
};

// fails if: the demotion suspends without `member.suspended` in the Room, or names other Collections than those the
// person lacks, or writes it as someone other than the Owner who demoted
it("the demotion writes member.suspended in the Room, with the Collection the person lacks", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId, collectionId } = await scenario(deps);

  await demote(deps, ada, bea);

  expect(await accessLines(deps, ada, roomId)).toEqual([
    {
      type: "member.suspended",
      author: { type: "user", id: ada.userId },
      payload: { userId: bea.userId, name: "Bea", collections: [{ collectionId, name: "Sales playbook" }] },
    },
  ]);
});

// fails if: the demotion suspends an Owner who holds a grant to every Collection the Room asks
it("an Owner demoted with a grant to every Collection of the Room stays active", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId, collectionId } = await scenario(deps);
  const granted = await grantAccess(deps, ada, { collectionId, userId: bea.userId });
  if (!granted.ok) throw new Error(granted.error.code);

  await demote(deps, ada, bea);

  expect(codeOf(await listRoomEvents(deps, bea, { roomId, limit: 50 }))).toBe("ok");
  expect(await accessLines(deps, ada, roomId)).toEqual([]);
});

// fails if: an Owner made Manager keeps reading every Collection by role: a Manager reads only what they are granted
// (ADR-0107)
it("an Owner made Manager without a grant stops reading the Room, with member.suspended", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId } = await scenario(deps);

  await demote(deps, ada, bea, "manager");

  expect(codeOf(await listRoomEvents(deps, bea, { roomId, limit: 50 }))).toBe("room_not_found");
  expect((await accessLines(deps, ada, roomId)).map((line) => line.type)).toEqual(["member.suspended"]);
});

// fails if: the grants of a Manager are not read, so a Manager is suspended where their grants cover the Room
it("an Owner made Manager with a grant to every Collection of the Room stays active", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId, collectionId } = await scenario(deps);
  const granted = await grantAccess(deps, ada, { collectionId, userId: bea.userId });
  if (!granted.ok) throw new Error(granted.error.code);

  await demote(deps, ada, bea, "manager");

  expect(codeOf(await listRoomEvents(deps, bea, { roomId, limit: 50 }))).toBe("ok");
  expect(await accessLines(deps, ada, roomId)).toEqual([]);
});

// fails if: making a suspended member a Manager brings them back to a Room whose Collection they still lack
it("a suspended member made Manager stays suspended in the Room", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId } = await scenario(deps);
  await demote(deps, ada, bea);

  await demote(deps, ada, bea, "manager");

  expect(codeOf(await listRoomEvents(deps, bea, { roomId, limit: 50 }))).toBe("room_not_found");
  expect((await accessLines(deps, ada, roomId)).map((line) => line.type)).toEqual(["member.suspended"]);
});

// fails if: a demotion the database refuses (the last Owner) still suspends the person somewhere
it("a refused demotion of the last Owner suspends nobody", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId } = await scenario(deps);
  await demote(deps, ada, bea);
  const before = await accessLines(deps, ada, roomId);

  // Ada, now the only Owner, holds no grant either: the demotion would suspend her in Launch.
  expect(await changeWorkspaceRole(deps, ada, { userId: ada.userId, role: "member" })).toEqual({
    ok: false,
    error: { code: "last_owner" },
  });

  expect(codeOf(await listRoomEvents(deps, ada, { roomId, limit: 50 }))).toBe("ok");
  expect(await accessLines(deps, ada, roomId)).toEqual(before);
});

// fails if: a suspended member promoted to Owner, who reads every Collection by role, stays suspended, or comes back
// without `member.reinstated` in the Room
it("an Owner demoted and promoted again comes back to the Room with member.reinstated", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId } = await scenario(deps);
  await demote(deps, ada, bea);

  const promoted = await changeWorkspaceRole(deps, ada, { userId: bea.userId, role: "owner" });

  expect(promoted.ok && promoted.value.role).toBe("owner");
  expect(codeOf(await listRoomEvents(deps, bea, { roomId, limit: 50 }))).toBe("ok");
  expect((await accessLines(deps, ada, roomId)).at(-1)).toEqual({
    type: "member.reinstated",
    author: { type: "user", id: ada.userId },
    payload: { userId: bea.userId, name: "Bea", collections: [] },
  });
});

/** Ada makes a Room with Bea in it, linked to a new Collection of its own when `collection` is given. */
async function roomWithBea(deps: TestDeps, owner: AuthContext, member: AuthContext, name: string, collection?: string) {
  const room = await createRoom(deps, owner, { name });
  if (!room.ok) throw new Error(room.error.code);
  const roomId = room.value.id;
  const added = await addRoomMember(deps, owner, { roomId, eventId: randomUUID(), userId: member.userId }, entryAccess);
  if (!added.ok) throw new Error(added.error.code);
  if (collection === undefined) return { roomId, collectionId: undefined };
  const created = await createCollection(deps, owner, { name: collection, items: [] });
  if (!created.ok) throw new Error(created.error.code);
  const linked = await linkCollection(deps, owner, { roomId, eventId: randomUUID(), collectionId: created.value.id });
  if (!linked.ok) throw new Error(linked.error.code);
  return { roomId, collectionId: created.value.id };
}

// fails if: the demotion or the promotion leaves out any Room the person is in (only the first or the last Room of
// the list changes), or touches a Room that asks no Collection
it("a demoted Owner is suspended in each Room whose Collection they lack, and comes back to each on promotion", async () => {
  const deps = makeTestDeps();
  const owner = (await ownerOfNewWorkspace(deps, ada)).auth;
  const other = (await personIn(deps, owner.workspaceId, bea, "owner")).auth;
  const launch = await roomWithBea(deps, owner, other, "Launch", "Sales playbook");
  const lounge = await roomWithBea(deps, owner, other, "Lounge");
  const pricing = await roomWithBea(deps, owner, other, "Pricing", "Price list");
  const readable = async () =>
    Promise.all(
      [launch, lounge, pricing].map(async ({ roomId }) =>
        codeOf(await listRoomEvents(deps, other, { roomId, limit: 50 })),
      ),
    );

  await demote(deps, owner, other);

  expect(await readable()).toEqual(["room_not_found", "ok", "room_not_found"]);
  expect(await accessLines(deps, owner, launch.roomId)).toEqual([
    {
      type: "member.suspended",
      author: { type: "user", id: owner.userId },
      payload: {
        userId: other.userId,
        name: "Bea",
        collections: [{ collectionId: launch.collectionId, name: "Sales playbook" }],
      },
    },
  ]);
  expect(await accessLines(deps, owner, pricing.roomId)).toEqual([
    {
      type: "member.suspended",
      author: { type: "user", id: owner.userId },
      payload: {
        userId: other.userId,
        name: "Bea",
        collections: [{ collectionId: pricing.collectionId, name: "Price list" }],
      },
    },
  ]);
  expect(await accessLines(deps, owner, lounge.roomId)).toEqual([]);

  const promoted = await changeWorkspaceRole(deps, owner, { userId: other.userId, role: "owner" });
  if (!promoted.ok) throw new Error(promoted.error.code);

  expect(await readable()).toEqual(["ok", "ok", "ok"]);
  for (const { roomId } of [launch, pricing]) {
    expect((await accessLines(deps, owner, roomId)).at(-1)).toEqual({
      type: "member.reinstated",
      author: { type: "user", id: owner.userId },
      payload: { userId: other.userId, name: "Bea", collections: [] },
    });
  }
  expect(await accessLines(deps, owner, lounge.roomId)).toEqual([]);
});

// fails if: a demotion in one workspace suspends anyone in a Room of another workspace
it("a demotion in one workspace leaves the Rooms of another workspace as they were", async () => {
  const deps = makeTestDeps();
  const acme = await scenario(deps);
  const globex = await scenario(deps, { first: cal, second: dan });

  await demote(deps, acme.ada, acme.bea);

  expect(codeOf(await listRoomEvents(deps, acme.bea, { roomId: acme.roomId, limit: 50 }))).toBe("room_not_found");
  expect(codeOf(await listRoomEvents(deps, globex.bea, { roomId: globex.roomId, limit: 50 }))).toBe("ok");
  expect(await accessLines(deps, globex.ada, globex.roomId)).toEqual([]);
});

// fails if: a demotion and a grant of the same person at the same time deadlock (40P01), or leave the person suspended
// although they end up holding the grant. Both take the workspace row first; either may get it first.
it.each([
  ["the demotion", "the grant"],
  ["the grant", "the demotion"],
])("with %s arriving before %s, the person ends active, without a deadlock", async (first) => {
  const deps = makeTestDeps();
  const { ada, bea, roomId, collectionId } = await scenario(deps);
  const demotion = async () => codeOf(await changeWorkspaceRole(deps, ada, { userId: bea.userId, role: "member" }));
  const grant = async () => codeOf(await grantAccess(deps, ada, { collectionId, userId: bea.userId }));
  const [one, other] = first === "the demotion" ? [demotion, grant] : [grant, demotion];

  const pending = await holdingWorkspace(ada.workspaceId, async () => {
    const { pending: a } = await startAndWait(1, one);
    const { pending: b } = await startAndWait(2, other);
    return [a, b];
  });

  expect(await Promise.all(pending)).toEqual(["ok", "ok"]);
  expect(codeOf(await listRoomEvents(deps, bea, { roomId, limit: 50 }))).toBe("ok");
});
