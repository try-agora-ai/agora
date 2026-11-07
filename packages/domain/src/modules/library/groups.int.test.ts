import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps, unreachableDb } from "../../testing/deps.ts";
import { holdingCollection, holdingRoom, holdingWorkspace, startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { ATLAS } from "../../testing/runs.ts";
import { testWorker } from "../../testing/worker.ts";
import { createAgent, editAgent } from "../agents/index.ts";
import { setAgentPermission } from "../identity/index.ts";
import {
  addRoomAgent,
  addRoomMember,
  createRoom,
  findRoomAgentStatus,
  listAccessEntries,
  listRoomEvents,
  removeFromWorkspace,
} from "../rooms/index.ts";
import { createCollection } from "./create-collection.ts";
import { entryAccess } from "./entry-requirement.ts";
import { getCollection } from "./get-collection.ts";
import { grantAccess } from "./grant-access.ts";
import { grantGroupAccess, listCollectionGroups, revokeGroupAccess } from "./group-grants.ts";
import {
  addGroupMember,
  createGroup,
  listGroups,
  previewGroupRemoval,
  removeGroup,
  removeGroupMember,
  renameGroup,
} from "./groups.ts";
import { linkCollection } from "./link-collection.ts";
import { listGrants } from "./list-grants.ts";
import { revokeAccess } from "./revoke-access.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const cal = { subject: "google-cal", email: "cal@acme.test", name: "Cal" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };
const abe = { subject: "google-abe", email: "abe@acme.test", name: "Abe" };

const codeOf = (result: { ok: boolean; error?: { code: string } }) => (result.ok ? "ok" : result.error?.code);

// A failed query reaches a test wrapped by Drizzle, with Postgres's error, and its code, as the cause.
const pgCode = (reason: unknown) =>
  reason instanceof Error && reason.cause instanceof Object && "code" in reason.cause
    ? reason.cause.code
    : String(reason);

function must<T>(result: { ok: true; value: T } | { ok: false; error: { code: string } }): T {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

async function newCollection(deps: TestDeps, owner: AuthContext, name: string) {
  return must(await createCollection(deps, owner, { name, items: [] })).id;
}

async function newRoom(deps: TestDeps, admin: AuthContext, name: string, members: AuthContext[]) {
  const roomId = must(await createRoom(deps, admin, { name })).id;
  for (const member of members) {
    must(await addRoomMember(deps, admin, { roomId, eventId: randomUUID(), userId: member.userId }, entryAccess));
  }
  return roomId;
}

async function newGroup(deps: TestDeps, owner: AuthContext, name: string) {
  return must(await createGroup(deps, owner, { name })).id;
}

const reads = async (deps: TestDeps, person: AuthContext, collectionId: string) =>
  codeOf(await getCollection(deps, person, collectionId));
const readsRoom = async (deps: TestDeps, person: AuthContext, roomId: string) =>
  codeOf(await listRoomEvents(deps, person, { roomId, limit: 50 }));

/**
 * Ada owns the workspace and the Collection Sales; Bea, a member with her own grant, is the admin of Launch, which
 * requires Sales; Cal entered Launch with a grant that was then revoked, so he is suspended there.
 */
const namesOf = async (deps: TestDeps, owner: AuthContext) =>
  must(await listGroups(deps, owner)).map((group) => group.name);

async function scenario(deps: TestDeps) {
  const owner = await ownerOfNewWorkspace(deps, ada);
  const admin = await personIn(deps, owner.auth.workspaceId, bea, "member");
  const member = await personIn(deps, owner.auth.workspaceId, cal, "member");
  const sales = await newCollection(deps, owner.auth, "Sales");
  must(await grantAccess(deps, owner.auth, { collectionId: sales, userId: admin.auth.userId }));
  must(await grantAccess(deps, owner.auth, { collectionId: sales, userId: member.auth.userId }));
  const launch = await newRoom(deps, admin.auth, "Launch", [member.auth]);
  must(await linkCollection(deps, admin.auth, { roomId: launch, eventId: randomUUID(), collectionId: sales }));
  must(await revokeAccess(deps, owner.auth, { collectionId: sales, userId: member.auth.userId }));
  return { ada: owner.auth, bea: admin.auth, cal: member.auth, sales, launch };
}

async function accessLines(deps: TestDeps, viewer: AuthContext, roomId: string) {
  const page = must(await listRoomEvents(deps, viewer, { roomId, limit: 50 }));
  return page.events.flatMap((event) =>
    event.type === "member.suspended" || event.type === "member.reinstated"
      ? [{ type: event.type, payload: event.payload }]
      : [],
  );
}

// fails if: joining a group with a grant does not give access and bring the person back to the Room, with
// member.reinstated naming the Collection, or leaving it does not take access away and suspend them again
it("joining a group with a grant reads the Collection and comes back to the Room; leaving suspends them again", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, sales, launch } = await scenario(deps);
  const team = await newGroup(deps, ada, "Sales team");
  expect(await grantGroupAccess(deps, ada, { collectionId: sales, groupId: team })).toEqual({
    ok: true,
    value: { granted: true, reinstated: 0 },
  });
  // Launch does not require Notes: its return names only Sales.
  must(await grantGroupAccess(deps, ada, { collectionId: await newCollection(deps, ada, "Notes"), groupId: team }));

  expect(await addGroupMember(deps, ada, { groupId: team, userId: cal.userId })).toEqual({
    ok: true,
    value: { added: true, reinstated: 1 },
  });
  expect([await reads(deps, cal, sales), await readsRoom(deps, cal, launch)]).toEqual(["ok", "ok"]);

  expect(await removeGroupMember(deps, ada, { groupId: team, userId: cal.userId })).toEqual({
    ok: true,
    value: { removed: true, suspended: 1 },
  });
  expect([await reads(deps, cal, sales), await readsRoom(deps, cal, launch)]).toEqual([
    "collection_not_found",
    "room_not_found",
  ]);
  const collections = [{ collectionId: sales, name: "Sales" }];
  expect((await accessLines(deps, bea, launch)).slice(-2)).toEqual([
    { type: "member.reinstated", payload: { userId: cal.userId, name: "Cal", collections } },
    { type: "member.suspended", payload: { userId: cal.userId, name: "Cal", collections } },
  ]);
});

// fails if: a group's grant to a Collection skips a member already in the group, or revoking it leaves them reading
it("granting a group gives each of its people access, and revoking it suspends them", async () => {
  const deps = makeTestDeps();
  const { ada, cal, sales, launch } = await scenario(deps);
  const team = await newGroup(deps, ada, "Sales team");
  must(await addGroupMember(deps, ada, { groupId: team, userId: cal.userId }));
  expect(await reads(deps, cal, sales)).toBe("collection_not_found");

  expect(await grantGroupAccess(deps, ada, { collectionId: sales, groupId: team })).toEqual({
    ok: true,
    value: { granted: true, reinstated: 1 },
  });
  expect(await readsRoom(deps, cal, launch)).toBe("ok");
  expect(await grantGroupAccess(deps, ada, { collectionId: sales, groupId: team })).toEqual({
    ok: true,
    value: { granted: false, reinstated: 0 },
  });

  expect(await revokeGroupAccess(deps, ada, { collectionId: sales, groupId: team })).toEqual({
    ok: true,
    value: { revoked: true, suspended: 1 },
  });
  expect(await readsRoom(deps, cal, launch)).toBe("room_not_found");
  expect(await revokeGroupAccess(deps, ada, { collectionId: sales, groupId: team })).toEqual({
    ok: true,
    value: { revoked: false, suspended: 0 },
  });
});

// fails if: leaving a group takes away a grant given to the person, or revoking that grant ignores the group's
it("a grant of the person's own and a group's are independent: losing one keeps the other", async () => {
  const deps = makeTestDeps();
  const { ada, cal, sales, launch } = await scenario(deps);
  const team = await newGroup(deps, ada, "Sales team");
  must(await grantGroupAccess(deps, ada, { collectionId: sales, groupId: team }));
  must(await addGroupMember(deps, ada, { groupId: team, userId: cal.userId }));
  must(await grantAccess(deps, ada, { collectionId: sales, userId: cal.userId }));

  expect(await removeGroupMember(deps, ada, { groupId: team, userId: cal.userId })).toEqual({
    ok: true,
    value: { removed: true, suspended: 0 },
  });
  expect(await readsRoom(deps, cal, launch)).toBe("ok");

  must(await addGroupMember(deps, ada, { groupId: team, userId: cal.userId }));
  expect(await revokeAccess(deps, ada, { collectionId: sales, userId: cal.userId })).toEqual({
    ok: true,
    value: { revoked: true, suspended: 0 },
  });
  expect(await readsRoom(deps, cal, launch)).toBe("ok");
  // The Access tab lists people one by one only by their own grants; the group's are listed with the group.
  expect(must(await listGrants(deps, ada, sales)).map((grant) => grant.name)).toEqual(["Bea"]);
});

// fails if: a group's maintainer grant does not let its people manage the Collection, or a role change is not applied
it("a group granted as maintainer manages the Collection; set back to reader, it no longer does", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, sales } = await scenario(deps);
  const team = await newGroup(deps, ada, "Sales team");
  must(await addGroupMember(deps, ada, { groupId: team, userId: cal.userId }));

  must(await grantGroupAccess(deps, ada, { collectionId: sales, groupId: team, role: "maintainer" }));
  expect(codeOf(await listGrants(deps, cal, sales))).toBe("ok");
  expect(must(await getCollection(deps, ada, sales)).maintainers.map((person) => person.name)).toEqual(["Cal"]);
  // Who joins later receives the group's role too.
  must(await addGroupMember(deps, ada, { groupId: team, userId: bea.userId }));
  expect(codeOf(await listGrants(deps, bea, sales))).toBe("ok");

  expect(await grantGroupAccess(deps, ada, { collectionId: sales, groupId: team, role: "maintainer" })).toEqual({
    ok: true,
    value: { granted: false, reinstated: 0 },
  });
  expect(await grantGroupAccess(deps, ada, { collectionId: sales, groupId: team, role: "reader" })).toEqual({
    ok: true,
    value: { granted: false, reinstated: 0 },
  });
  expect(codeOf(await listGrants(deps, cal, sales))).toBe("forbidden");
  expect(codeOf(await listGrants(deps, bea, sales))).toBe("forbidden");
  const listed = must(await listCollectionGroups(deps, ada, sales));
  expect(listed.grants).toEqual([
    {
      groupId: team,
      name: "Sales team",
      role: "reader",
      memberCount: 2,
      grantedBy: { id: ada.userId, name: "Ada" },
      grantedAt: expect.any(Date),
    },
  ]);
  expect(listed.groups).toEqual([]);
});

// fails if: removing a group leaves its people reading, or the preview names someone who keeps access, or misses a Room
it("the preview of a group's removal names who loses what, and the removal suspends them", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, sales, launch } = await scenario(deps);
  const late = (await personIn(deps, ada.workspaceId, abe, "member")).auth;
  const handbook = must(await createCollection(deps, ada, { name: "Handbook", items: [], audience: "open" })).id;
  const team = await newGroup(deps, ada, "Sales team");
  must(await grantGroupAccess(deps, ada, { collectionId: sales, groupId: team }));
  must(await grantGroupAccess(deps, ada, { collectionId: handbook, groupId: team }));
  for (const person of [ada, bea, cal, late]) {
    must(await addGroupMember(deps, ada, { groupId: team, userId: person.userId }));
  }
  must(await addRoomMember(deps, bea, { roomId: launch, eventId: randomUUID(), userId: late.userId }, entryAccess));

  // Ada reads every Collection as Owner, Bea holds her own grant and Handbook is open: Abe and Cal lose Sales, and
  // Launch with it, which counts once.
  const loses = [{ id: sales, name: "Sales" }];
  expect(await previewGroupRemoval(deps, ada, team)).toEqual({
    ok: true,
    value: {
      people: [
        { userId: late.userId, name: "Abe", collections: loses, roomCount: 1 },
        { userId: cal.userId, name: "Cal", collections: loses, roomCount: 1 },
      ],
      roomCount: 1,
    },
  });
  expect(must(await listGroups(deps, ada)).map((group) => group.members.map((person) => person.name))).toEqual([
    ["Abe", "Ada", "Bea", "Cal"],
  ]);
  // Who left the workspace reads nothing already, and is not named; nor does it see the group.
  must(await removeFromWorkspace(deps, ada, { userId: late.userId }));
  expect(codeOf(await addGroupMember(deps, late, { groupId: team, userId: late.userId }))).toBe("group_not_found");
  expect(must(await previewGroupRemoval(deps, ada, team)).people.map((person) => person.name)).toEqual(["Cal"]);
  expect(must(await listGroups(deps, ada)).map((group) => group.members.map((person) => person.name))).toEqual([
    ["Ada", "Bea", "Cal"],
  ]);
  expect(must(await listCollectionGroups(deps, ada, sales)).grants.map((grant) => grant.memberCount)).toEqual([3]);
  expect(await removeGroup(deps, ada, team)).toEqual({ ok: true, value: { suspended: 1 } });
  expect([await readsRoom(deps, cal, launch), await readsRoom(deps, bea, launch)]).toEqual(["room_not_found", "ok"]);
  expect(must(await listGroups(deps, ada))).toEqual([]);
  expect(codeOf(await removeGroup(deps, ada, team))).toBe("group_not_found");
  // The name is given back.
  expect(codeOf(await createGroup(deps, ada, { name: "Sales team" }))).toBe("ok");
});

// fails if: a member manages groups, or a group's name is taken twice in a workspace
it("only an Owner manages groups, and an active group's name is unique in any case", async () => {
  const deps = makeTestDeps();
  const { ada, cal } = await scenario(deps);
  const team = await newGroup(deps, ada, "Sales team");

  expect(codeOf(await createGroup(deps, cal, { name: "Mine" }))).toBe("forbidden");
  expect(codeOf(await renameGroup(deps, cal, { groupId: team, name: "Mine" }))).toBe("forbidden");
  expect(codeOf(await addGroupMember(deps, cal, { groupId: team, userId: cal.userId }))).toBe("forbidden");
  expect(codeOf(await removeGroupMember(deps, cal, { groupId: team, userId: cal.userId }))).toBe("forbidden");
  expect(codeOf(await removeGroup(deps, cal, team))).toBe("forbidden");
  expect(codeOf(await previewGroupRemoval(deps, cal, team))).toBe("forbidden");
  expect(codeOf(await listGroups(deps, cal))).toBe("forbidden");

  expect(codeOf(await createGroup(deps, ada, { name: "SALES TEAM" }))).toBe("group_name_taken");
  const other = await newGroup(deps, ada, "Support");
  expect(codeOf(await renameGroup(deps, ada, { groupId: other, name: "sales team" }))).toBe("group_name_taken");
  expect(await renameGroup(deps, ada, { groupId: other, name: "Customer care" })).toEqual({
    ok: true,
    value: { renamed: true },
  });
  expect(await renameGroup(deps, ada, { groupId: other, name: "Customer care" })).toEqual({
    ok: true,
    value: { renamed: false },
  });
  expect(must(await listGroups(deps, ada)).map((group) => group.name)).toEqual(["Customer care", "Sales team"]);
});

// fails if: a person who does not see the Collection learns it exists through a group's grant, or a reader changes it
it("a group's grant to a Collection: not found for whoever does not see it, forbidden for a reader", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, sales } = await scenario(deps);
  const team = await newGroup(deps, ada, "Sales team");
  const input = { collectionId: sales, groupId: team };

  expect(codeOf(await grantGroupAccess(deps, cal, input))).toBe("collection_not_found");
  expect(codeOf(await revokeGroupAccess(deps, cal, input))).toBe("collection_not_found");
  expect(codeOf(await listCollectionGroups(deps, cal, sales))).toBe("collection_not_found");
  expect(codeOf(await grantGroupAccess(deps, bea, input))).toBe("forbidden");
  expect(codeOf(await listCollectionGroups(deps, bea, sales))).toBe("forbidden");
  expect(must(await listCollectionGroups(deps, ada, sales))).toEqual({
    grants: [],
    groups: [{ id: team, name: "Sales team", memberCount: 0 }],
  });
});

// fails if: a workspace sees, changes or fills another's group, or a group's grant reaches another workspace's Collection
it("groups stay in their workspace", async () => {
  const deps = makeTestDeps();
  const { ada, sales } = await scenario(deps);
  const team = await newGroup(deps, ada, "Sales team");
  const globex = await ownerOfNewWorkspace(deps, linus, "Globex");
  const theirs = await newGroup(deps, globex.auth, "Sales team");

  expect(must(await listGroups(deps, globex.auth)).map((group) => group.id)).toEqual([theirs]);
  expect(codeOf(await addGroupMember(deps, globex.auth, { groupId: team, userId: globex.auth.userId }))).toBe(
    "group_not_found",
  );
  expect(codeOf(await addGroupMember(deps, ada, { groupId: team, userId: globex.auth.userId }))).toBe(
    "person_not_found",
  );
  expect(codeOf(await grantGroupAccess(deps, globex.auth, { collectionId: sales, groupId: theirs }))).toBe(
    "collection_not_found",
  );
  expect(codeOf(await grantGroupAccess(deps, ada, { collectionId: sales, groupId: theirs }))).toBe("group_not_found");
  expect(codeOf(await previewGroupRemoval(deps, globex.auth, team))).toBe("group_not_found");
});

// fails if: a person taken out of a group while its grant to a Collection is in progress keeps a grant derived from it
it("leaving the group while the group's grant waits: the person ends without access", async () => {
  const deps = makeTestDeps();
  const { ada, cal, sales } = await scenario(deps);
  const team = await newGroup(deps, ada, "Sales team");
  must(await addGroupMember(deps, ada, { groupId: team, userId: cal.userId }));

  // The grant read the group's people (Cal among them) and waits for the Collection; the removal comes after.
  const { granted, removed } = await holdingCollection(sales, async () => {
    const granting = await startAndWait(1, () => grantGroupAccess(deps, ada, { collectionId: sales, groupId: team }));
    const removing = await startAndWait(2, () => removeGroupMember(deps, ada, { groupId: team, userId: cal.userId }));
    return { granted: granting.pending, removed: removing.pending };
  });

  expect([codeOf(await granted), codeOf(await removed)]).toEqual(["ok", "ok"]);
  expect(await reads(deps, cal, sales)).toBe("collection_not_found");
});

// fails if: a person who joins a group while its grant to a Collection is in progress ends without the derived grant
it("joining the group while the group's grant waits: the person ends with access", async () => {
  const deps = makeTestDeps();
  const { ada, cal, sales, launch } = await scenario(deps);
  const team = await newGroup(deps, ada, "Sales team");

  const { granted, added } = await holdingCollection(sales, async () => {
    const granting = await startAndWait(1, () => grantGroupAccess(deps, ada, { collectionId: sales, groupId: team }));
    const adding = await startAndWait(2, () => addGroupMember(deps, ada, { groupId: team, userId: cal.userId }));
    return { granted: granting.pending, added: adding.pending };
  });

  expect([codeOf(await granted), codeOf(await added)]).toEqual(["ok", "ok"]);
  expect([await reads(deps, cal, sales), await readsRoom(deps, cal, launch)]).toEqual(["ok", "ok"]);
});

// fails if: a group's change and a person's own revoke, or two groups' changes, hold the same rows in opposite orders
// (40P01, deadlock detected), or leave the person active where they lack access
it("a group's removal, a revoke of the person's own grant and another group's revoke at once all finish", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, sales, launch } = await scenario(deps);
  const pricing = await newCollection(deps, ada, "Pricing");
  must(await grantAccess(deps, ada, { collectionId: pricing, userId: bea.userId }));
  must(await grantAccess(deps, ada, { collectionId: pricing, userId: cal.userId }));
  const team = await newGroup(deps, ada, "Sales team");
  const other = await newGroup(deps, ada, "Pricing team");
  must(await grantGroupAccess(deps, ada, { collectionId: sales, groupId: team }));
  must(await grantGroupAccess(deps, ada, { collectionId: pricing, groupId: other }));
  must(await addGroupMember(deps, ada, { groupId: team, userId: cal.userId }));
  must(await addGroupMember(deps, ada, { groupId: other, userId: cal.userId }));
  must(await linkCollection(deps, bea, { roomId: launch, eventId: randomUUID(), collectionId: pricing }));

  // All three wait at Launch, where Cal is active and which requires both Collections, each having read what it
  // changes: Sales through one group, Pricing of his own and through the other.
  const results = await holdingRoom(launch, async () => {
    const removal = await startAndWait(1, () => removeGroup(deps, ada, team));
    const revoke = await startAndWait(2, () => revokeAccess(deps, ada, { collectionId: pricing, userId: cal.userId }));
    const theirs = await startAndWait(3, () => revokeGroupAccess(deps, ada, { collectionId: pricing, groupId: other }));
    return [removal.pending, revoke.pending, theirs.pending];
  });

  const settled = await Promise.allSettled(results);
  expect(settled.map((one) => (one.status === "fulfilled" ? codeOf(one.value) : pgCode(one.reason)))).toEqual([
    "ok",
    "ok",
    "ok",
  ]);
  expect(await readsRoom(deps, cal, launch)).toBe("room_not_found");
  const suspended = (await accessLines(deps, bea, launch)).filter((line) => line.type === "member.suspended");
  // The first, from the scenario's revoke; then once more, whichever change took his access away.
  expect(suspended).toHaveLength(2);
});

// fails if: two creations or renames to one name at once both succeed, or the loser gets an error instead of the code
it("two creations, or two renames, with the same name at once: one succeeds, the other gets group_name_taken", async () => {
  const deps = makeTestDeps();
  const { ada } = await scenario(deps);
  const first = await newGroup(deps, ada, "One");
  const second = await newGroup(deps, ada, "Two");

  // Both pass the readable check while the workspace row is held, and meet at the unique index.
  const pending = await holdingWorkspace(ada.workspaceId, async () => {
    const started = [];
    started.push(await startAndWait(1, () => createGroup(deps, ada, { name: "Same" })));
    started.push(await startAndWait(2, () => createGroup(deps, ada, { name: "same" })));
    started.push(await startAndWait(3, () => renameGroup(deps, ada, { groupId: first, name: "Other" })));
    started.push(await startAndWait(4, () => renameGroup(deps, ada, { groupId: second, name: "OTHER" })));
    return started.map((operation) => operation.pending);
  });
  const codes = (await Promise.all(pending)).map(codeOf);

  expect([codes.slice(0, 2).sort(), codes.slice(2).sort()]).toEqual([
    ["group_name_taken", "ok"],
    ["group_name_taken", "ok"],
  ]);
});

// fails if: the group's changes write no log line, or one with a name or without its ids (ADR-0014)
it("each change of a group writes one log line with ids only", async () => {
  const deps = makeTestDeps();
  const { ada, cal, sales } = await scenario(deps);
  const team = await newGroup(deps, ada, "Sales team");
  must(await renameGroup(deps, ada, { groupId: team, name: "Revenue" }));
  must(await addGroupMember(deps, ada, { groupId: team, userId: cal.userId }));
  must(await grantGroupAccess(deps, ada, { collectionId: sales, groupId: team }));
  must(await revokeGroupAccess(deps, ada, { collectionId: sales, groupId: team }));
  must(await removeGroupMember(deps, ada, { groupId: team, userId: cal.userId }));
  must(await removeGroup(deps, ada, team));

  const ids = { groupId: `group_${team}`, workspaceId: `workspace_${ada.workspaceId}`, actorId: `user_${ada.userId}` };
  const person = { ...ids, subjectId: `user_${cal.userId}` };
  const onSales = { ...ids, collectionId: `collection_${sales}` };
  const lines = deps.logger.lines.filter((line) => String(line.msg).startsWith("group "));
  expect(
    lines.map(({ msg, groupId, workspaceId, actorId, subjectId, collectionId }) => ({
      msg,
      groupId,
      workspaceId,
      actorId,
      subjectId,
      collectionId,
    })),
  ).toEqual([
    { msg: "group created", ...ids, subjectId: undefined, collectionId: undefined },
    { msg: "group renamed", ...ids, subjectId: undefined, collectionId: undefined },
    { msg: "group member added", ...person, collectionId: undefined },
    { msg: "group access granted", ...onSales, subjectId: undefined },
    { msg: "group access revoked", ...onSales, subjectId: undefined },
    { msg: "group member removed", ...person, collectionId: undefined },
    { msg: "group removed", ...ids, subjectId: undefined, collectionId: undefined },
  ]);
  expect(lines.every((line) => !JSON.stringify(line).includes("Revenue"))).toBe(true);
});

// fails if: a group's grant that completes what a suspended agent knows for every member does not bring it back
it("a group's grant that gives every member what a suspended agent knows brings the agent back", async () => {
  const deps = makeTestDeps();
  const { ada, cal, sales } = await scenario(deps);
  const atlas = must(await createAgent(deps, ada, { ...ATLAS, collectionIds: [] })).id;
  const deals = await newRoom(deps, ada, "Deals", [cal]);
  must(await addRoomAgent(deps, ada, { roomId: deals, eventId: randomUUID(), agentId: atlas }));
  // Cal does not read what Atlas now knows: it stays in Deals, suspended.
  must(await editAgent(deps, ada, atlas, { ...ATLAS, collectionIds: [sales] }));
  expect(await findRoomAgentStatus(deps.db, ada, deals, atlas)).toBe("suspended");
  const team = await newGroup(deps, ada, "Sales team");
  must(await addGroupMember(deps, ada, { groupId: team, userId: cal.userId }));

  must(await grantGroupAccess(deps, ada, { collectionId: sales, groupId: team }));
  expect(await findRoomAgentStatus(deps.db, ada, deals, atlas)).toBe("active");
});

/** Runs `race` while a test connection holds `FOR UPDATE` on the person's active grants to the Collection. */
async function holdingGrants<T>(collectionId: string, userId: string, race: () => Promise<T>): Promise<T> {
  const holder = await testWorker().db.$client.connect();
  try {
    await holder.query("begin");
    await holder.query(
      "select id from collection_grant where collection_id = $1 and user_id = $2 and status = 'active' for update",
      [collectionId, userId],
    );
    const raced = await race();
    await holder.query("rollback");
    return raced;
  } finally {
    holder.release();
  }
}

// fails if: a removal from the group that read the Rooms before a link of the Collection to another Room committed
// does not start again, and leaves the person active there without access
it("leaving a group while the Collection is linked to another of the person's Rooms: suspended in both", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, sales, launch } = await scenario(deps);
  const team = await newGroup(deps, ada, "Sales team");
  must(await grantGroupAccess(deps, ada, { collectionId: sales, groupId: team }));
  must(await addGroupMember(deps, ada, { groupId: team, userId: cal.userId }));
  const pricing = await newRoom(deps, bea, "Pricing", [cal]);

  // The link holds the Collection and waits on Cal's grant; the removal, which read the Rooms before the link
  // committed, waits on the Collection.
  const { linked, removed } = await holdingGrants(sales, cal.userId, async () => {
    const linking = await startAndWait(1, () =>
      linkCollection(deps, bea, { roomId: pricing, eventId: randomUUID(), collectionId: sales }),
    );
    const removing = await startAndWait(2, () => removeGroupMember(deps, ada, { groupId: team, userId: cal.userId }));
    return { linked: linking.pending, removed: removing.pending };
  });

  expect(codeOf(await linked)).toBe("ok");
  expect(await removed).toEqual({ ok: true, value: { removed: true, suspended: 2 } });
  expect([await readsRoom(deps, cal, launch), await readsRoom(deps, cal, pricing)]).toEqual([
    "room_not_found",
    "room_not_found",
  ]);
});

// fails if: a group's change writes no audit entry per person and Collection, or one of the wrong type, or adding or
// taking out again writes anything
it("each person's access through a group is in the log of audit; repeating a change writes nothing", async () => {
  let at = Date.parse("2026-01-01T00:00:00.000Z");
  const tick = () => {
    at += 1000;
    return new Date(at);
  };
  const deps = makeTestDeps({ clock: { now: tick } });
  const { ada, bea, cal, sales } = await scenario(deps);
  const before = (await listAccessEntries(deps.db, ada, sales)).length;
  const team = await newGroup(deps, ada, "Sales team");
  must(await addGroupMember(deps, ada, { groupId: team, userId: cal.userId }));
  must(await grantGroupAccess(deps, ada, { collectionId: sales, groupId: team }));
  expect(await addGroupMember(deps, ada, { groupId: team, userId: cal.userId })).toEqual({
    ok: true,
    value: { added: false, reinstated: 0 },
  });
  must(await addGroupMember(deps, ada, { groupId: team, userId: bea.userId }));
  must(await grantGroupAccess(deps, ada, { collectionId: sales, groupId: team, role: "maintainer" }));
  must(await removeGroupMember(deps, ada, { groupId: team, userId: bea.userId }));
  expect(await removeGroupMember(deps, ada, { groupId: team, userId: bea.userId })).toEqual({
    ok: true,
    value: { removed: false, suspended: 0 },
  });
  must(await revokeGroupAccess(deps, ada, { collectionId: sales, groupId: team }));

  const entries = (await listAccessEntries(deps.db, ada, sales))
    .slice(before)
    .map(({ type, actorId, subjectId }) => `${type} by ${actorId === ada.userId ? "Ada" : actorId} to ${subjectId}`);
  // The role change writes one entry per person in the same instant, in no order of its own.
  expect([...entries.slice(0, 2), ...entries.slice(2, 4).sort(), ...entries.slice(4)]).toEqual([
    `access.granted by Ada to ${cal.userId}`,
    `access.granted by Ada to ${bea.userId}`,
    ...[`access.granted by Ada to ${bea.userId}`, `access.granted by Ada to ${cal.userId}`].sort(),
    `access.revoked by Ada to ${bea.userId}`,
    `access.revoked by Ada to ${cal.userId}`,
  ]);
});

// fails if: a group's change takes all of its people's grants for update, so an edit by one of them, holding their own
// grants for share and then reading another's, waits on the group's change while it waits on the edit (40P01, ADR-0091)
it("an edit by a person of the group and a revoke of the group's grant in disjoint Rooms both finish", async () => {
  let at = Date.parse("2026-11-04T13:00:00Z");
  const tick = () => {
    at += 1000;
    return new Date(at);
  };
  const deps = makeTestDeps({ clock: { now: tick } });
  const owner = (await ownerOfNewWorkspace(deps, ada)).auth;
  const bob = (await personIn(deps, owner.workspaceId, bea, "member")).auth;
  const eva = (await personIn(deps, owner.workspaceId, cal, "member")).auth;
  must(await setAgentPermission(deps, owner, { userId: eva.userId, allowed: true }));
  const edited = await newCollection(deps, owner, "Edited");
  const shared = await newCollection(deps, owner, "Shared");
  // Bob's grant is older than Eva's: taking every grant of the group's people for update meets it first.
  must(await grantAccess(deps, owner, { collectionId: edited, userId: bob.userId }));
  must(await grantAccess(deps, owner, { collectionId: edited, userId: eva.userId }));
  const team = await newGroup(deps, owner, "Team");
  must(await grantGroupAccess(deps, owner, { collectionId: shared, groupId: team }));
  for (const person of [bob, eva]) must(await addGroupMember(deps, owner, { groupId: team, userId: person.userId }));
  const atlas = must(await createAgent(deps, eva, { ...ATLAS, collectionIds: [] })).id;
  const editing = await newRoom(deps, owner, "Editing", [bob]);
  must(await addRoomAgent(deps, owner, { roomId: editing, eventId: randomUUID(), agentId: atlas }));

  // The edit holds Eva's grants for share and parks before reading Bob's.
  const resume = Promise.withResolvers<void>();
  const reached = Promise.withResolvers<void>();
  const parked = {
    ...deps,
    agentRooms: {
      ...deps.agentRooms,
      async applyKnowledge(...args: Parameters<TestDeps["agentRooms"]["applyKnowledge"]>) {
        reached.resolve();
        await resume.promise;
        return deps.agentRooms.applyKnowledge(...args);
      },
    },
  };
  const edit = editAgent(parked, eva, atlas, { ...ATLAS, collectionIds: [edited] });
  edit.catch(() => undefined);
  let revoking: { pending: ReturnType<typeof revokeGroupAccess> };
  try {
    await reached.promise;
    revoking = await startAndWait(1, () => revokeGroupAccess(deps, owner, { collectionId: shared, groupId: team }));
  } finally {
    resume.resolve();
  }

  const settled = await Promise.allSettled([edit, revoking.pending]);
  expect(settled.map((one) => (one.status === "fulfilled" ? codeOf(one.value) : pgCode(one.reason)))).toEqual([
    "ok",
    "ok",
  ]);
  expect(await reads(deps, eva, shared)).toBe("collection_not_found");
});

// fails if: a revoke through a group brings back an agent that waited only for the person it suspends, which a
// person's revoke never does (ADR-0054)
it("revoking a group's grant suspends its person and brings no agent back", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, sales } = await scenario(deps);
  const notes = await newCollection(deps, ada, "Notes");
  must(await grantAccess(deps, ada, { collectionId: notes, userId: bea.userId }));
  const team = await newGroup(deps, ada, "Sales team");
  must(await grantGroupAccess(deps, ada, { collectionId: sales, groupId: team }));
  must(await addGroupMember(deps, ada, { groupId: team, userId: cal.userId }));
  const deals = await newRoom(deps, ada, "Deals", [bea, cal]);
  must(await linkCollection(deps, ada, { roomId: deals, eventId: randomUUID(), collectionId: sales }));
  const atlas = must(await createAgent(deps, ada, { ...ATLAS, collectionIds: [] })).id;
  must(await addRoomAgent(deps, ada, { roomId: deals, eventId: randomUUID(), agentId: atlas }));
  // Cal does not read Notes: Atlas waits for him.
  must(await editAgent(deps, ada, atlas, { ...ATLAS, collectionIds: [notes] }));
  expect(await findRoomAgentStatus(deps.db, ada, deals, atlas)).toBe("suspended");

  expect(await revokeGroupAccess(deps, ada, { collectionId: sales, groupId: team })).toEqual({
    ok: true,
    value: { revoked: true, suspended: 2 },
  });
  expect(await findRoomAgentStatus(deps.db, ada, deals, atlas)).toBe("suspended");
});

// fails if: a group's grant gives a derived grant, and an audit entry, to someone of the group who left the workspace
it("a group's grant does not reach who left the workspace", async () => {
  // Entries of one instant come in no order of their own: each change gets its own second.
  let at = Date.parse("2026-01-01T00:00:00.000Z");
  const tick = () => {
    at += 1000;
    return new Date(at);
  };
  const deps = makeTestDeps({ clock: { now: tick } });
  const { ada, bea, cal, sales } = await scenario(deps);
  const team = await newGroup(deps, ada, "Sales team");
  for (const person of [bea, cal]) must(await addGroupMember(deps, ada, { groupId: team, userId: person.userId }));
  must(await removeFromWorkspace(deps, ada, { userId: cal.userId }));
  const before = (await listAccessEntries(deps.db, ada, sales)).length;

  must(await grantGroupAccess(deps, ada, { collectionId: sales, groupId: team, role: "reader" }));
  must(await grantGroupAccess(deps, ada, { collectionId: sales, groupId: team, role: "maintainer" }));

  const subjects = (await listAccessEntries(deps.db, ada, sales)).slice(before).map((entry) => entry.subjectId);
  expect(subjects).toEqual([bea.userId, bea.userId]);
  expect(must(await listCollectionGroups(deps, ada, sales)).grants.map((grant) => grant.memberCount)).toEqual([1]);
});

// fails if: a created group is not listed with what it was given, or the list is not by name in any case
it("an Owner creates groups, listed by name in any case", async () => {
  const now = new Date("2026-11-07T10:00:00.000Z");
  const deps = makeTestDeps({ clock: { now: () => now } });
  const { ada } = await scenario(deps);

  const created = must(await createGroup(deps, ada, { name: "sales" }));
  must(await createGroup(deps, ada, { name: "Accounts" }));

  expect(created).toEqual({ id: expect.any(String), name: "sales", createdAt: now, members: [] });
  expect(must(await listGroups(deps, ada))).toEqual([
    { id: expect.any(String), name: "Accounts", createdAt: now, members: [] },
    { id: created.id, name: "sales", createdAt: now, members: [] },
  ]);
});

// fails if: a Manager is refused groups (ADR-0107), or a member or a person who left creates, renames or lists them
it("an Owner or a Manager manages groups; a member and a person who left get forbidden", async () => {
  const deps = makeTestDeps();
  const { ada, cal } = await scenario(deps);
  const team = await newGroup(deps, ada, "Sales team");

  for (const person of [cal]) {
    expect(codeOf(await createGroup(deps, person, { name: "Mine" }))).toBe("forbidden");
    expect(codeOf(await renameGroup(deps, person, { groupId: team, name: "Mine" }))).toBe("forbidden");
    expect(codeOf(await listGroups(deps, person))).toBe("forbidden");
  }
  const manager = (await personIn(deps, ada.workspaceId, linus, "manager")).auth;
  const theirs = must(await createGroup(deps, manager, { name: "Managed" })).id;
  expect(codeOf(await renameGroup(deps, manager, { groupId: theirs, name: "Managed well" }))).toBe("ok");
  expect(await namesOf(deps, manager)).toEqual(["Managed well", "Sales team"]);
  must(await removeFromWorkspace(deps, ada, { userId: cal.userId }));
  expect(codeOf(await createGroup(deps, cal, { name: "Mine" }))).toBe("forbidden");
  expect(codeOf(await renameGroup(deps, cal, { groupId: team, name: "Mine" }))).toBe("forbidden");
  expect(codeOf(await listGroups(deps, cal))).toBe("forbidden");
  expect(await namesOf(deps, ada)).toEqual(["Managed well", "Sales team"]);
});

// fails if: two active groups share a name in any case, a rename to its own name writes, or a group renames to another's
it("an active group's name is unique in any case; renaming to the same name changes nothing", async () => {
  const deps = makeTestDeps();
  const { ada } = await scenario(deps);
  const team = await newGroup(deps, ada, "Sales team");
  const other = await newGroup(deps, ada, "Support");

  expect(codeOf(await createGroup(deps, ada, { name: "SALES TEAM" }))).toBe("group_name_taken");
  expect(codeOf(await renameGroup(deps, ada, { groupId: other, name: "sales team" }))).toBe("group_name_taken");
  expect(await renameGroup(deps, ada, { groupId: team, name: "Sales team" })).toEqual({
    ok: true,
    value: { renamed: false },
  });
  // A group keeps its own name in other capitals.
  expect(await renameGroup(deps, ada, { groupId: team, name: "SALES TEAM" })).toEqual({
    ok: true,
    value: { renamed: true },
  });
  expect(await renameGroup(deps, ada, { groupId: other, name: "Customer care" })).toEqual({
    ok: true,
    value: { renamed: true },
  });
  expect(await namesOf(deps, ada)).toEqual(["Customer care", "SALES TEAM"]);
});

// fails if: a workspace lists or renames another's group, or its names collide with another's
it("the record of groups stays in its workspace", async () => {
  const deps = makeTestDeps();
  const { ada } = await scenario(deps);
  const team = await newGroup(deps, ada, "Sales team");
  const globex = (await ownerOfNewWorkspace(deps, linus, "Globex")).auth;

  const theirs = await newGroup(deps, globex, "Sales team");
  expect(must(await listGroups(deps, globex)).map((group) => group.id)).toEqual([theirs]);
  expect(codeOf(await renameGroup(deps, globex, { groupId: team, name: "Mine" }))).toBe("group_not_found");
  expect(await namesOf(deps, ada)).toEqual(["Sales team"]);
});

// fails if: a change of a group writes no log line, one without its ids, one with its name (ADR-0014), or a refused
// creation or a rename that changed nothing writes one
it("creating and renaming a group each write one log line with ids only", async () => {
  const deps = makeTestDeps();
  const { ada, cal } = await scenario(deps);
  const team = await newGroup(deps, ada, "Sales team");
  expect(codeOf(await createGroup(deps, cal, { name: "Refused" }))).toBe("forbidden");
  must(await renameGroup(deps, ada, { groupId: team, name: "Revenue" }));
  must(await renameGroup(deps, ada, { groupId: team, name: "Revenue" }));
  expect(codeOf(await createGroup(deps, ada, { name: "Revenue" }))).toBe("group_name_taken");

  const ids = { groupId: `group_${team}`, workspaceId: `workspace_${ada.workspaceId}`, actorId: `user_${ada.userId}` };
  const lines = deps.logger.lines.filter((line) => String(line.msg).startsWith("group "));
  expect(lines.map(({ msg, groupId, workspaceId, actorId }) => ({ msg, groupId, workspaceId, actorId }))).toEqual([
    { msg: "group created", ...ids },
    { msg: "group renamed", ...ids },
  ]);
  expect(JSON.stringify(lines)).not.toContain("Revenue");
});

// fails if: a failure that is not the unique index of the names is answered as a taken name instead of failing loudly
it("a database that does not answer makes creating and renaming fail, not answer group_name_taken", async () => {
  const deps = makeTestDeps();
  const { ada } = await scenario(deps);
  const team = await newGroup(deps, ada, "Sales team");
  const down = { ...deps, db: unreachableDb() };

  await expect(createGroup(down, ada, { name: "Other" })).rejects.toThrow();
  await expect(renameGroup(down, ada, { groupId: team, name: "Other" })).rejects.toThrow();
});
