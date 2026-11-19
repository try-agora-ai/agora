import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { agentBringingIn, agentKnows, roomAgentsForget } from "../../testing/library.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { mentionOf, roomWithAgent } from "../../testing/runs.ts";
import { addRoomMember, createRoom, listRoomEvents, postMessage } from "../rooms/index.ts";
import { changeRunState, postRunReply, queueRuns } from "../runs/index.ts";
import { createCollection } from "./create-collection.ts";
import { entryAccess, findEntryRequirement } from "./entry-requirement.ts";
import { grantAccess } from "./grant-access.ts";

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

/** ADR-0082: the Room requires `collectionId` once an agent that knows it, made by `admin`, enters. */
const link = async (deps: TestDeps, admin: AuthContext, roomId: string, collectionId: string) =>
  (await agentBringingIn(deps, admin, roomId, [collectionId])).added;

async function versionsInLog(deps: TestDeps, viewer: AuthContext, roomId: string) {
  const page = await listRoomEvents(deps, viewer, { roomId, limit: 50 });
  if (!page.ok) throw new Error(page.error.code);
  return page.value.events.flatMap((event) =>
    event.type === "collection.added" || event.type === "collection.removed"
      ? [[event.type, event.payload.permissionsVersion]]
      : [],
  );
}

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

// fails if: the entry requirement leaves out a Collection that left after the agent answered while it was there, counts
// one that came and left with no answer in between (or answered only after it left), or leaves out one in the Room; or
// if what a person lacks ignores their grants or an Owner's role
it("the entry requirement: the Room's Collections and those that left after its agent answered with them", async () => {
  const deps = makeTestDeps();
  const {
    owner: ada,
    roomId,
    agentId,
  } = await roomWithAgent(deps, { subject: "google-ada", email: "ada@acme.test", name: "Ada" });
  const answered = await newCollection(deps, ada, "Answered");
  const quiet = await newCollection(deps, ada, "Quiet");
  const linked = await newCollection(deps, ada, "Linked");
  const know = (collectionId: string) => agentKnows(deps, ada, agentId, [collectionId]);
  const forget = (collectionId: string) => roomAgentsForget(deps, ada, roomId, collectionId);

  await know(answered);
  await agentAnswers(deps, ada, roomId, agentId);
  await forget(answered);
  await know(quiet);
  await forget(quiet);
  await agentAnswers(deps, ada, roomId, agentId);
  await know(linked);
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

// fails if: a Collection that left with only people's messages posted while it was there stays in the entry
// requirement (P9 asks for an agent's answer), or one that left after an agent's answer leaves it
it("the entry requirement keeps a Collection that left only when an agent, not a person, answered while it was there", async () => {
  const deps = makeTestDeps();
  const {
    owner: ada,
    roomId,
    agentId,
  } = await roomWithAgent(deps, { subject: "google-ada", email: "ada@acme.test", name: "Ada" });
  const talked = await newCollection(deps, ada, "Talked");
  const answered = await newCollection(deps, ada, "Answered");
  const know = (collectionId: string) => agentKnows(deps, ada, agentId, [collectionId]);
  const forget = (collectionId: string) => roomAgentsForget(deps, ada, roomId, collectionId);
  const say = async (text: string) => {
    const posted = await postMessage(deps, ada, { roomId, eventId: randomUUID(), text });
    if (!posted.ok) throw new Error(posted.error.code);
  };

  await know(talked);
  await say("Let's look at the playbook.");
  await say("Agreed, after lunch.");
  await forget(talked);
  expect(await entryOf(deps, ada, roomId, ada.userId)).toEqual({ ok: true, value: { required: [], missing: [] } });

  await know(answered);
  await agentAnswers(deps, ada, roomId, agentId);
  await forget(answered);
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

// fails if: another workspace brings an agent into the Room, reads its log and version, or its own agents move the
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
