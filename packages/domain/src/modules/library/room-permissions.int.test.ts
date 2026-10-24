import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { holdingRoom, startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { mentionOf, roomWithAgent } from "../../testing/runs.ts";
import { testWorker } from "../../testing/worker.ts";
import { addRoomMember, createRoom, listRoomEvents, postMessage, removeRoomMember } from "../rooms/index.ts";
import { changeRunState, postRunReply, queueRuns } from "../runs/index.ts";
import { createCollection } from "./create-collection.ts";
import { entryAccess, findEntryRequirement } from "./entry-requirement.ts";
import { grantAccess } from "./grant-access.ts";
import { linkCollection } from "./link-collection.ts";
import { listRoomCollections } from "./list-room-collections.ts";
import { revokeAccess } from "./revoke-access.ts";
import { unlinkCollection } from "./unlink-collection.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const cal = { subject: "google-cal", email: "cal@acme.test", name: "Cal" };

/**
 * Ada owns the workspace and made the Collection Sales playbook; Bea, a member of the workspace with a grant to it, is
 * the admin of Launch, and Cal an ordinary member of the Room, with no grant.
 */
async function scenario(deps: TestDeps) {
  const owner = await ownerOfNewWorkspace(deps, ada);
  const admin = await personIn(deps, owner.auth.workspaceId, bea, "member");
  const member = await personIn(deps, owner.auth.workspaceId, cal, "member");
  const room = await createRoom(deps, admin.auth, { name: "Launch" });
  if (!room.ok) throw new Error(room.error.code);
  await addMember(deps, admin.auth, room.value.id, member.auth);
  const created = await createCollection(deps, owner.auth, { name: "Sales playbook", items: [] });
  if (!created.ok) throw new Error(created.error.code);
  await grant(deps, owner.auth, created.value.id, admin.auth);
  return { ada: owner.auth, bea: admin.auth, cal: member.auth, roomId: room.value.id, collectionId: created.value.id };
}

async function addMember(deps: TestDeps, admin: AuthContext, roomId: string, person: AuthContext) {
  const added = await addRoomMember(deps, admin, { roomId, eventId: randomUUID(), userId: person.userId }, entryAccess);
  if (!added.ok) throw new Error(added.error.code);
}

async function grant(deps: TestDeps, owner: AuthContext, collectionId: string, person: AuthContext) {
  const granted = await grantAccess(deps, owner, { collectionId, userId: person.userId });
  if (!granted.ok) throw new Error(granted.error.code);
}

const codeOf = (result: { ok: boolean; error?: { code: string } }) => (result.ok ? "ok" : result.error?.code);

const link = (deps: TestDeps, actor: AuthContext, roomId: string, collectionId: string, eventId = randomUUID()) =>
  linkCollection(deps, actor, { roomId, eventId, collectionId });

async function eventTypes(deps: TestDeps, viewer: AuthContext, roomId: string) {
  const page = await listRoomEvents(deps, viewer, { roomId, limit: 50 });
  if (!page.ok) throw new Error(page.error.code);
  return page.value.events.map((event) => event.type);
}

async function linkedNames(deps: TestDeps, viewer: AuthContext, roomId: string) {
  const listed = await listRoomCollections(deps, viewer, roomId);
  if (!listed.ok) throw new Error(listed.error.code);
  return listed.value.map((linked) => linked.name);
}

// fails if: a Collection is linked to a Room with an active member who holds no grant to it (the leak accepted in
// epic 2, D14), or the refusal does not name who lacks access, or it still writes the link or an event
it("linking a Collection to a Room with an active member without a grant is refused with that member, writing nothing", async () => {
  const deps = makeTestDeps();
  const { bea, cal, roomId, collectionId } = await scenario(deps);
  const before = await eventTypes(deps, bea, roomId);

  expect(await link(deps, bea, roomId, collectionId)).toEqual({
    ok: false,
    error: { code: "members_without_access", userIds: [cal.userId] },
  });

  expect(await linkedNames(deps, bea, roomId)).toEqual([]);
  expect(await eventTypes(deps, bea, roomId)).toEqual(before);
});

async function versionsInLog(deps: TestDeps, viewer: AuthContext, roomId: string) {
  const page = await listRoomEvents(deps, viewer, { roomId, limit: 50 });
  if (!page.ok) throw new Error(page.error.code);
  return page.value.events.flatMap((event) =>
    event.type === "collection.added" || event.type === "collection.removed"
      ? [[event.type, event.payload.permissionsVersion]]
      : [],
  );
}

// fails if: a link or an unlink does not add one to the version, its event does not carry the new version, a resend
// of the same eventId adds one again, or a refused link leaves the version changed
it("each link and unlink adds one to the version, carried by its event; a resend and a refusal add nothing", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, roomId, collectionId } = await scenario(deps);
  expect(codeOf(await link(deps, bea, roomId, collectionId))).toBe("members_without_access");
  await grant(deps, ada, collectionId, cal);
  const eventId = randomUUID();

  expect(codeOf(await link(deps, bea, roomId, collectionId, eventId))).toBe("ok");
  expect(codeOf(await link(deps, bea, roomId, collectionId, eventId))).toBe("ok");
  expect(codeOf(await unlinkCollection(deps, bea, { roomId, eventId: randomUUID(), collectionId }))).toBe("ok");
  expect(codeOf(await link(deps, bea, roomId, collectionId))).toBe("ok");

  expect(await versionsInLog(deps, cal, roomId)).toEqual([
    ["collection.added", 1],
    ["collection.removed", 2],
    ["collection.added", 3],
  ]);
});

// fails if: an Owner of the workspace, who reads every Collection by role, is counted as lacking access for having
// no grant
it("an Owner of the workspace in the Room, without a grant, does not block the link", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, roomId, collectionId } = await scenario(deps);
  await grant(deps, ada, collectionId, cal);
  await addMember(deps, bea, roomId, ada);

  expect(codeOf(await link(deps, bea, roomId, collectionId))).toBe("ok");
  expect(await linkedNames(deps, ada, roomId)).toEqual(["Sales playbook"]);
});

// fails if: a person who left the Room still counts among its members when its permissions grow
it("a member who left the Room does not block the link", async () => {
  const deps = makeTestDeps();
  const { bea, cal, roomId, collectionId } = await scenario(deps);
  const removed = await removeRoomMember(deps, bea, { roomId, eventId: randomUUID(), userId: cal.userId });
  if (!removed.ok) throw new Error(removed.error.code);

  expect(codeOf(await link(deps, bea, roomId, collectionId))).toBe("ok");
  expect(await linkedNames(deps, bea, roomId)).toEqual(["Sales playbook"]);
});

// fails if: the link reads the members' grants before its locks, and a revoke that commits while it waits for the
// Room leaves the Collection linked with an active member who no longer holds a grant
it("a revoke of the only member's grant while the link waits for the Room: the link is refused", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, roomId, collectionId } = await scenario(deps);
  await grant(deps, ada, collectionId, cal);

  const { pending } = await holdingRoom(roomId, async () => {
    const started = await startAndWait(1, () => link(deps, bea, roomId, collectionId));
    expect(await revokeAccess(deps, ada, { collectionId, userId: cal.userId })).toEqual({
      ok: true,
      value: { revoked: true, suspended: 0 },
    });
    return started;
  });

  expect(await pending).toEqual({ ok: false, error: { code: "members_without_access", userIds: [cal.userId] } });
  expect(await linkedNames(deps, bea, roomId)).toEqual([]);
});

// fails if: the link reads the members' grants without waiting for a revoke in progress, which holds the Collection's
// row, and links a Collection the member loses access to as it commits
it("a link waits for a revoke in progress of the only member's grant, and is then refused", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, roomId, collectionId } = await scenario(deps);
  await grant(deps, ada, collectionId, cal);
  // The revoke in progress, as `revokeAccess` does it: the Collection's row locked first, then the grant marked.
  const revoker = await testWorker().db.$client.connect();
  try {
    await revoker.query("begin");
    await revoker.query("select id from collection where id = $1 for update", [collectionId]);
    await revoker.query(
      "update collection_grant set status = 'revoked', revoked_by = $3, revoked_at = now() where collection_id = $1 and user_id = $2 and status = 'active'",
      [collectionId, cal.userId, ada.userId],
    );
    const { pending } = await startAndWait(1, () => link(deps, bea, roomId, collectionId));
    await revoker.query("commit");

    expect(await pending).toEqual({ ok: false, error: { code: "members_without_access", userIds: [cal.userId] } });
  } finally {
    revoker.release();
  }
  expect(await linkedNames(deps, bea, roomId)).toEqual([]);
});

/** Ada asks Atlas in the Room and its run posts a reply there: an agent's answer in the log. */
async function agentAnswers(deps: TestDeps, owner: AuthContext, roomId: string, agentId: string) {
  const asked = await postMessage(deps, owner, {
    roomId,
    eventId: randomUUID(),
    text: "@Atlas go",
    ...mentionOf("@Atlas go", agentId),
  });
  if (!asked.ok) throw new Error(asked.error.code);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: asked.value.event.seq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  await changeRunState(deps, owner, { runId: run.runId, status: "working" });
  const posted = await postRunReply(deps, owner, { runId: run.runId, text: "Done." });
  if (!posted.ok) throw new Error(posted.error.code);
}

async function newCollection(deps: TestDeps, owner: AuthContext, name: string) {
  const created = await createCollection(deps, owner, { name, items: [] });
  if (!created.ok) throw new Error(created.error.code);
  return created.value.id;
}

async function entryOf(deps: TestDeps, auth: AuthContext, roomId: string, userId: string) {
  return deps.db.transaction((tx) => findEntryRequirement({ db: tx, logger: deps.logger }, auth, { roomId, userId }));
}

// fails if: the entry requirement leaves out a Collection unlinked after an agent answered while it was linked, counts
// one linked and unlinked with no answer in between (or answered only after it left), or leaves out a linked one; or
// if what a person lacks ignores their grants or an Owner's role
it("the entry requirement: linked Collections and unlinked ones an agent answered with while they were linked", async () => {
  const deps = makeTestDeps();
  const {
    owner: ada,
    roomId,
    agentId,
  } = await roomWithAgent(deps, { subject: "google-ada", email: "ada@acme.test", name: "Ada" });
  const answered = await newCollection(deps, ada, "Answered");
  const quiet = await newCollection(deps, ada, "Quiet");
  const linked = await newCollection(deps, ada, "Linked");
  const unlink = (collectionId: string) => unlinkCollection(deps, ada, { roomId, eventId: randomUUID(), collectionId });

  expect(codeOf(await link(deps, ada, roomId, answered))).toBe("ok");
  await agentAnswers(deps, ada, roomId, agentId);
  expect(codeOf(await unlink(answered))).toBe("ok");
  expect(codeOf(await link(deps, ada, roomId, quiet))).toBe("ok");
  expect(codeOf(await unlink(quiet))).toBe("ok");
  await agentAnswers(deps, ada, roomId, agentId);
  expect(codeOf(await link(deps, ada, roomId, linked))).toBe("ok");
  const dan = await personIn(
    deps,
    ada.workspaceId,
    { subject: "google-dan", email: "dan@acme.test", name: "Dan" },
    "member",
  );
  await grant(deps, ada, linked, dan.auth);

  // By id: the test's clock is fixed, so ids made at the same instant have no order of creation.
  const required = [answered, linked].sort();
  expect(await entryOf(deps, ada, roomId, dan.auth.userId)).toEqual({
    ok: true,
    value: { required, missing: [answered] },
  });
  expect(await entryOf(deps, ada, roomId, ada.userId)).toEqual({ ok: true, value: { required, missing: [] } });
});

// fails if: a Collection unlinked with only people's messages posted while it was linked stays in the entry
// requirement (P9 asks for an agent's answer), or one unlinked after an agent's answer leaves it
it("the entry requirement keeps an unlinked Collection only when an agent, not a person, answered while it was linked", async () => {
  const deps = makeTestDeps();
  const {
    owner: ada,
    roomId,
    agentId,
  } = await roomWithAgent(deps, { subject: "google-ada", email: "ada@acme.test", name: "Ada" });
  const talked = await newCollection(deps, ada, "Talked");
  const answered = await newCollection(deps, ada, "Answered");
  const unlink = (collectionId: string) => unlinkCollection(deps, ada, { roomId, eventId: randomUUID(), collectionId });
  const say = async (text: string) => {
    const posted = await postMessage(deps, ada, { roomId, eventId: randomUUID(), text });
    if (!posted.ok) throw new Error(posted.error.code);
  };

  expect(codeOf(await link(deps, ada, roomId, talked))).toBe("ok");
  await say("Let's look at the playbook.");
  await say("Agreed, after lunch.");
  expect(codeOf(await unlink(talked))).toBe("ok");
  expect(await entryOf(deps, ada, roomId, ada.userId)).toEqual({ ok: true, value: { required: [], missing: [] } });

  expect(codeOf(await link(deps, ada, roomId, answered))).toBe("ok");
  await agentAnswers(deps, ada, roomId, agentId);
  expect(codeOf(await unlink(answered))).toBe("ok");
  expect(await entryOf(deps, ada, roomId, ada.userId)).toEqual({
    ok: true,
    value: { required: [answered], missing: [] },
  });
});

// fails if: a person of the workspace who does not read the Room learns its entry requirement, for someone else or for
// themself, or a member learns another member's; or the admin, or a member asking about themself, is refused
it("only the Room's admin, or a reader about themself, reads an entry requirement; anyone else gets room_not_found", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, roomId, collectionId } = await scenario(deps);
  await grant(deps, ada, collectionId, cal);
  expect(codeOf(await link(deps, bea, roomId, collectionId))).toBe("ok");
  const dan = await personIn(
    deps,
    ada.workspaceId,
    { subject: "google-dan", email: "dan@acme.test", name: "Dan" },
    "member",
  );
  const notFound = { ok: false, error: { code: "room_not_found" } };

  expect(await entryOf(deps, dan.auth, roomId, cal.userId)).toEqual(notFound);
  expect(await entryOf(deps, dan.auth, roomId, dan.auth.userId)).toEqual(notFound);
  expect(await entryOf(deps, cal, roomId, bea.userId)).toEqual(notFound);
  expect(await entryOf(deps, ada, roomId, cal.userId)).toEqual(notFound);

  expect(await entryOf(deps, bea, roomId, dan.auth.userId)).toEqual({
    ok: true,
    value: { required: [collectionId], missing: [collectionId] },
  });
  expect(await entryOf(deps, cal, roomId, cal.userId)).toEqual({
    ok: true,
    value: { required: [collectionId], missing: [] },
  });
  expect(await entryOf(deps, ada, roomId, ada.userId)).toEqual({
    ok: true,
    value: { required: [collectionId], missing: [] },
  });
});

// fails if: another workspace links to or unlinks from the Room, reads its log and version, or its own links move the
// Room's version, or it reads the Room's entry requirement
it("another workspace neither sees nor changes the Room's version, and reads no entry requirement of it", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, roomId, collectionId } = await scenario(deps);
  await grant(deps, ada, collectionId, cal);
  expect(codeOf(await link(deps, bea, roomId, collectionId))).toBe("ok");
  const zed = await ownerOfNewWorkspace(
    deps,
    { subject: "google-zed", email: "zed@globex.test", name: "Zed" },
    "Globex",
  );
  const theirs = await createRoom(deps, zed.auth, { name: "Elsewhere" });
  if (!theirs.ok) throw new Error(theirs.error.code);
  const theirCollection = await newCollection(deps, zed.auth, "Globex playbook");

  expect(codeOf(await link(deps, zed.auth, roomId, theirCollection))).toBe("room_not_found");
  expect(codeOf(await unlinkCollection(deps, zed.auth, { roomId, eventId: randomUUID(), collectionId }))).toBe(
    "room_not_found",
  );
  expect(codeOf(await listRoomEvents(deps, zed.auth, { roomId, limit: 50 }))).toBe("room_not_found");
  expect(codeOf(await link(deps, zed.auth, theirs.value.id, theirCollection))).toBe("ok");
  expect(await entryOf(deps, zed.auth, roomId, cal.userId)).toEqual({ ok: false, error: { code: "room_not_found" } });

  expect(await versionsInLog(deps, cal, roomId)).toEqual([["collection.added", 1]]);
  expect(await versionsInLog(deps, zed.auth, theirs.value.id)).toEqual([["collection.added", 1]]);
  expect(await entryOf(deps, bea, roomId, cal.userId)).toEqual({
    ok: true,
    value: { required: [collectionId], missing: [] },
  });
});

// fails if: the refusal for the members is not logged, or its line leaves out how many lack access, or names them
it("a link refused for the members logs one line with the Room, the Collection and how many lack access", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId, collectionId } = await scenario(deps);
  const dan = await personIn(
    deps,
    ada.workspaceId,
    { subject: "google-dan", email: "dan@acme.test", name: "Dan" },
    "member",
  );
  await addMember(deps, bea, roomId, dan.auth);

  expect(codeOf(await link(deps, bea, roomId, collectionId))).toBe("members_without_access");

  const refused = deps.logger.lines.filter((line) => line.msg === "room collection change refused");
  expect(
    refused.map(({ roomId, collectionId, reason, missingCount }) => ({ roomId, collectionId, reason, missingCount })),
  ).toEqual([
    {
      roomId: `room_${roomId}`,
      collectionId: `collection_${collectionId}`,
      reason: "members_without_access",
      missingCount: 2,
    },
  ]);
  expect(JSON.stringify(refused)).not.toContain("Cal");
});
