import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { holdingRoom, startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { ATLAS, mentionOf, roomWithAgent } from "../../testing/runs.ts";
import { signIn } from "../../testing/sign-in.ts";
import { testWorker } from "../../testing/worker.ts";
import { editAgent } from "../agents/index.ts";
import { invitePerson, resolveViewer } from "../identity/index.ts";
import {
  acceptInviteIntoDefaultRoom,
  addRoomMember,
  createRoom,
  findRoomAgentStatus,
  getRoom,
  joinRoom,
  listRoomCandidates,
  listRoomEvents,
  listRooms,
  postMessage,
  removeFromWorkspace,
} from "../rooms/index.ts";
import { changeRunState, postRunReply, queueRuns } from "../runs/index.ts";
import { createCollection } from "./create-collection.ts";
import { entryAccess } from "./entry-requirement.ts";
import { grantAccess } from "./grant-access.ts";
import { linkCollection } from "./link-collection.ts";
import { unlinkCollection } from "./unlink-collection.ts";

// #303: nobody enters a Room without reading every Collection of its entry requirement (ADR-0053).

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const cal = { subject: "google-cal", email: "cal@acme.test", name: "Cal" };
const dan = { subject: "google-dan", email: "dan@acme.test", name: "Dan" };

const codeOf = (result: { ok: boolean; error?: { code: string } }) => (result.ok ? "ok" : result.error?.code);

// fails if: suspended knowledge blocks entry, or granting only the older members returns an agent past a new member
it("a new member enters without the suspended agent's knowledge and must read it before the agent returns", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const first = (await personIn(deps, owner.workspaceId, cal, "member")).auth;
  const second = (await personIn(deps, owner.workspaceId, dan, "member")).auth;
  const pricing = await newCollection(deps, owner, "Pricing");
  expect(codeOf(await add(deps, owner, roomId, first))).toBe("ok");
  expect(codeOf(await editAgent(deps, owner, agentId, { ...ATLAS, collectionIds: [pricing] }))).toBe("ok");
  expect(await findRoomAgentStatus(deps.db, owner, roomId, agentId)).toBe("suspended");

  expect(codeOf(await add(deps, owner, roomId, second))).toBe("ok");
  await grant(deps, owner, pricing, first);
  expect(await findRoomAgentStatus(deps.db, owner, roomId, agentId)).toBe("suspended");
  await grant(deps, owner, pricing, second);
  expect(await findRoomAgentStatus(deps.db, owner, roomId, agentId)).toBe("active");
});

async function newCollection(deps: TestDeps, owner: AuthContext, name: string) {
  const created = await createCollection(deps, owner, { name, items: [] });
  if (!created.ok) throw new Error(created.error.code);
  return created.value.id;
}

async function grant(deps: TestDeps, owner: AuthContext, collectionId: string, person: AuthContext) {
  const granted = await grantAccess(deps, owner, { collectionId, userId: person.userId });
  if (!granted.ok) throw new Error(granted.error.code);
}

async function link(deps: TestDeps, admin: AuthContext, roomId: string, collectionId: string) {
  const linked = await linkCollection(deps, admin, { roomId, eventId: randomUUID(), collectionId });
  if (!linked.ok) throw new Error(linked.error.code);
}

const add = (deps: TestDeps, admin: AuthContext, roomId: string, person: AuthContext) =>
  addRoomMember(deps, admin, { roomId, eventId: randomUUID(), userId: person.userId }, entryAccess);

async function eventTypes(deps: TestDeps, viewer: AuthContext, roomId: string) {
  const page = await listRoomEvents(deps, viewer, { roomId, limit: 50 });
  if (!page.ok) throw new Error(page.error.code);
  return page.value.events.map((event) => event.type);
}

async function memberNames(deps: TestDeps, viewer: AuthContext, roomId: string) {
  const room = await getRoom(deps, viewer, roomId);
  if (!room.ok) throw new Error(room.error.code);
  return room.value.members.map((member) => member.name).sort();
}

/** #310: the Room's members include the suspended ones, so whether someone is active is read from their status. */
async function memberStatuses(deps: TestDeps, viewer: AuthContext, roomId: string) {
  const room = await getRoom(deps, viewer, roomId);
  if (!room.ok) throw new Error(room.error.code);
  return room.value.members.map((member) => [member.name, member.status]).sort();
}

/**
 * Ada owns the workspace and made Sales playbook and Pricing; Bea, a member with a grant to both, is the admin of
 * Launch, which uses both. Cal has a grant to Sales playbook only, Dan to none.
 */
async function scenario(deps: TestDeps) {
  const owner = await ownerOfNewWorkspace(deps, ada);
  const admin = await personIn(deps, owner.auth.workspaceId, bea, "member");
  const partial = await personIn(deps, owner.auth.workspaceId, cal, "member");
  const none = await personIn(deps, owner.auth.workspaceId, dan, "member");
  const sales = await newCollection(deps, owner.auth, "Sales playbook");
  const pricing = await newCollection(deps, owner.auth, "Pricing");
  for (const collectionId of [sales, pricing]) await grant(deps, owner.auth, collectionId, admin.auth);
  await grant(deps, owner.auth, sales, partial.auth);
  const room = await createRoom(deps, admin.auth, { name: "Launch" });
  if (!room.ok) throw new Error(room.error.code);
  await link(deps, admin.auth, room.value.id, sales);
  await link(deps, admin.auth, room.value.id, pricing);
  return { ada: owner.auth, bea: admin.auth, cal: partial.auth, dan: none.auth, roomId: room.value.id, sales, pricing };
}

// fails if: a person without a grant to one of the Room's Collections is added, the refusal does not name the
// Collection, or the refused addition still writes the membership or an event
it("adding a person without a grant to one of the Room's Collections is refused with it, writing nothing", async () => {
  const deps = makeTestDeps();
  const { bea, cal, roomId, pricing } = await scenario(deps);
  const before = await eventTypes(deps, bea, roomId);

  expect(await add(deps, bea, roomId, cal)).toEqual({
    ok: false,
    error: { code: "missing_access", collections: [{ collectionId: pricing, name: "Pricing" }] },
  });

  expect(await eventTypes(deps, bea, roomId)).toEqual(before);
  expect(await memberNames(deps, bea, roomId)).toEqual(["Bea"]);
  expect(await listRooms(deps, cal)).toEqual([]);
  expect(
    deps.logger.lines
      .filter((line) => line.msg === "room join refused")
      .map(({ reason, userId }) => ({ reason, named: JSON.stringify({ userId }).includes("Cal") })),
  ).toEqual([{ reason: "missing_access", named: false }]);
});

// fails if: a person with a grant to every Collection of the Room is refused once they have it
it("a person enters once they hold a grant to every Collection of the Room", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, roomId, pricing } = await scenario(deps);
  expect(codeOf(await add(deps, bea, roomId, cal))).toBe("missing_access");
  await grant(deps, ada, pricing, cal);

  expect(codeOf(await add(deps, bea, roomId, cal))).toBe("ok");
  expect(await memberNames(deps, bea, roomId)).toEqual(["Bea", "Cal"]);
});

// fails if: the entry requirement is read before the Room's lock, so an addition that waits there behind a link of a
// Collection enters with the requirement as it stood before the link, without reading the Collection just linked
it("an addition queued behind a link of a Collection the person lacks is refused with it", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const admin = await personIn(deps, owner.auth.workspaceId, bea, "member");
  const person = await personIn(deps, owner.auth.workspaceId, cal, "member");
  const sales = await newCollection(deps, owner.auth, "Sales playbook");
  const pricing = await newCollection(deps, owner.auth, "Pricing");
  for (const collectionId of [sales, pricing]) await grant(deps, owner.auth, collectionId, admin.auth);
  await grant(deps, owner.auth, sales, person.auth);
  const room = await createRoom(deps, admin.auth, { name: "Launch" });
  if (!room.ok) throw new Error(room.error.code);
  const roomId = room.value.id;
  await link(deps, admin.auth, roomId, sales);

  const [linking, adding] = await holdingRoom(roomId, async () => [
    await startAndWait(1, () =>
      linkCollection(deps, admin.auth, { roomId, eventId: randomUUID(), collectionId: pricing }),
    ),
    await startAndWait(2, () => add(deps, admin.auth, roomId, person.auth)),
  ]);

  expect(codeOf(await linking.pending)).toBe("ok");
  expect(await adding.pending).toEqual({
    ok: false,
    error: { code: "missing_access", collections: [{ collectionId: pricing, name: "Pricing" }] },
  });
  expect(await memberNames(deps, admin.auth, roomId)).toEqual(["Bea"]);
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

// fails if: a Collection unlinked after an agent answered with it while linked stops counting for the entry (P9), so
// a person without a grant to it reads the answers it fed
it("adding a person without a grant to an unlinked Collection an agent answered with is refused (P9)", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const answered = await newCollection(deps, owner, "Answered");
  await link(deps, owner, roomId, answered);
  await agentAnswers(deps, owner, roomId, agentId);
  const unlinked = await unlinkCollection(deps, owner, { roomId, eventId: randomUUID(), collectionId: answered });
  expect(codeOf(unlinked)).toBe("ok");
  const person = await personIn(deps, owner.workspaceId, cal, "member");

  expect(await add(deps, owner, roomId, person.auth)).toEqual({
    ok: false,
    error: { code: "missing_access", collections: [{ collectionId: answered, name: "Answered" }] },
  });
});

// fails if: an Owner, who reads every Collection by role, is refused "Join Room" for holding no grant
it("an Owner joins a Room with Collections through Join Room without any grant", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId } = await scenario(deps);

  expect(codeOf(await joinRoom(deps, ada, { roomId, eventId: randomUUID() }, entryAccess))).toBe("ok");
  expect(await memberNames(deps, bea, roomId)).toEqual(["Ada", "Bea"]);
});

// fails if: the list of candidates leaves out who cannot enter, does not say which Collections each one lacks, or
// says an Owner or a person with every grant lacks one
it("the candidates of the Room carry the Collections each person lacks", async () => {
  const deps = makeTestDeps();
  const { bea, roomId, sales, pricing } = await scenario(deps);

  const listed = await listRoomCandidates(deps, bea, roomId, entryAccess);
  if (!listed.ok) throw new Error(listed.error.code);
  const ordered = [
    { collectionId: sales, name: "Sales playbook" },
    { collectionId: pricing, name: "Pricing" },
  ].sort((a, b) => a.collectionId.localeCompare(b.collectionId));
  expect(listed.value.map((person) => [person.name, person.missingCollections])).toEqual([
    ["Ada", []],
    ["Cal", [{ collectionId: pricing, name: "Pricing" }]],
    ["Dan", ordered],
  ]);
});

/** `account` is invited by `owner` and accepts: they join the workspace, and its default Room. */
async function acceptsInvite(deps: TestDeps, owner: AuthContext, account: typeof cal) {
  const sent = await invitePerson(deps, owner, { email: account.email });
  if (!sent.ok) throw new Error(sent.error.code);
  const token = new URL(deps.mailer.lastLinkTo(account.email)).hash.replace(/^#token=/, "");
  const headers = await signIn(deps, "google", account);
  const viewer = await resolveViewer(deps, headers);
  if (!viewer) throw new Error("not signed in");
  const accepted = await acceptInviteIntoDefaultRoom(deps, viewer, token, entryAccess);
  const auth = (await resolveViewer(deps, headers))?.auth;
  return { accepted, auth };
}

async function generalOf(deps: TestDeps, owner: AuthContext) {
  const [general] = await listRooms(deps, owner);
  if (!general) throw new Error("the workspace has no default Room");
  return general.id;
}

// fails if: accepting an invite fails, or puts the person in a default Room with Collections they do not read as an
// active member who reads it, or without `member.suspended` naming what they lack; or they are offered to be added
it("accepting an invite with Collections in General puts the person in it suspended, and the acceptance goes on", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const general = await generalOf(deps, owner.auth);
  const sales = await newCollection(deps, owner.auth, "Sales playbook");
  await link(deps, owner.auth, general, sales);

  const { accepted, auth } = await acceptsInvite(deps, owner.auth, cal);

  expect(codeOf(accepted)).toBe("ok");
  if (!auth) throw new Error("the invitee acts in no workspace");
  // ADR-0054: a Room the person is suspended in comes in their list, marked, and nothing of it reaches them.
  expect((await listRooms(deps, auth)).map(({ id, suspended }) => ({ id, suspended }))).toEqual([
    { id: general, suspended: true },
  ]);
  expect(await memberStatuses(deps, owner.auth, general)).toEqual([
    ["Ada", "active"],
    ["Cal", "suspended"],
  ]);
  const page = await listRoomEvents(deps, owner.auth, { roomId: general, limit: 50 });
  if (!page.ok) throw new Error(page.error.code);
  expect(page.value.events.at(-1)).toMatchObject({
    type: "member.suspended",
    author: { type: "user", id: auth.userId },
    payload: { userId: auth.userId, name: "Cal", collections: [{ collectionId: sales, name: "Sales playbook" }] },
  });
  const candidates = await listRoomCandidates(deps, owner.auth, general, entryAccess);
  expect(candidates.ok && candidates.value.map((person) => person.name)).toEqual([]);
  expect(codeOf(await add(deps, owner.auth, general, auth))).toBe("already_a_member");
});

// fails if: the entry into General suspended uses a way of its own instead of #304's suspension (ADR-0054): the Room
// does not read the person entering and then suspended, the suspension writes no log line with ids, or a grant to
// what they lack does not bring them back
it("accepting an invite into General with Collections goes through the suspension of #304, and a grant brings the person back", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const general = await generalOf(deps, owner.auth);
  const sales = await newCollection(deps, owner.auth, "Sales playbook");
  await link(deps, owner.auth, general, sales);

  const { auth } = await acceptsInvite(deps, owner.auth, cal);
  if (!auth) throw new Error("the invitee acts in no workspace");

  expect((await eventTypes(deps, owner.auth, general)).slice(-2)).toEqual(["member.added", "member.suspended"]);
  expect(
    deps.logger.lines
      .filter((line) => line.msg === "room member suspended")
      .map(({ roomId, userId, collectionIds }) => ({ roomId, userId, collectionIds })),
  ).toEqual([
    {
      roomId: `room_${general}`,
      userId: `user_${auth.userId}`,
      collectionIds: [`collection_${sales}`],
    },
  ]);
  await grant(deps, owner.auth, sales, auth);
  expect((await eventTypes(deps, owner.auth, general)).at(-1)).toBe("member.reinstated");
  expect((await listRooms(deps, auth)).map((room) => room.id)).toEqual([general]);
});

// fails if: a grant reads the Rooms where the person is suspended while their return to the workspace, holding the
// grants they kept, enters General suspended, and leaves them suspended there with the grant it asks for
it("a grant waiting for a return into General suspended, which holds the grants the person kept, brings them back", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const general = await generalOf(deps, owner.auth);
  const sales = await newCollection(deps, owner.auth, "Sales playbook");
  const pricing = await newCollection(deps, owner.auth, "Pricing");
  const first = await acceptsInvite(deps, owner.auth, cal);
  if (!first.auth) throw new Error("the invitee acts in no workspace");
  const userId = first.auth.userId;
  // Leaving the workspace revokes no grant: Cal comes back holding the one to Pricing.
  await grant(deps, owner.auth, pricing, first.auth);
  expect(codeOf(await removeFromWorkspace(deps, owner.auth, { userId }))).toBe("ok");
  await link(deps, owner.auth, general, sales);
  const sent = await invitePerson(deps, owner.auth, { email: cal.email });
  if (!sent.ok) throw new Error(sent.error.code);
  const token = new URL(deps.mailer.lastLinkTo(cal.email)).hash.replace(/^#token=/, "");
  const headers = await signIn(deps, "google", cal);
  const viewer = await resolveViewer(deps, headers);
  if (!viewer) throw new Error("not signed in");

  // A change to the grant to Pricing, in progress, holds it: the acceptance waits there for Cal's grants, then the
  // grant to Sales, which already read the Rooms where Cal is suspended.
  const { accepted, granted } = await holdingGrant(pricing, userId, async () => {
    const accepting = await startAndWait(1, () => acceptInviteIntoDefaultRoom(deps, viewer, token, entryAccess));
    const granting = await startAndWait(2, () => grantAccess(deps, owner.auth, { collectionId: sales, userId }));
    return { accepted: accepting.pending, granted: granting.pending };
  });

  expect(codeOf(await accepted)).toBe("ok");
  expect(await granted).toEqual({ ok: true, value: { granted: true, reinstated: 1 } });
  const auth = (await resolveViewer(deps, headers))?.auth;
  if (!auth) throw new Error("the invitee acts in no workspace");
  expect(codeOf(await listRoomEvents(deps, auth, { roomId: general, limit: 50 }))).toBe("ok");
  expect((await eventTypes(deps, owner.auth, general)).slice(-3)).toEqual([
    "member.added",
    "member.suspended",
    "member.reinstated",
  ]);
});

/** Runs `race` while a test connection holds `FOR UPDATE` on the person's grant to the Collection. */
async function holdingGrant<T>(collectionId: string, userId: string, race: () => Promise<T>): Promise<T> {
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

// fails if: a default Room without Collections no longer takes the person in as an active member
it("accepting an invite with no Collection in General puts the person in it as an active member, as before", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const general = await generalOf(deps, owner.auth);

  const { accepted, auth } = await acceptsInvite(deps, owner.auth, cal);

  expect(codeOf(accepted)).toBe("ok");
  if (!auth) throw new Error("the invitee acts in no workspace");
  expect((await listRooms(deps, auth)).map((room) => room.id)).toEqual([general]);
  expect(await memberStatuses(deps, owner.auth, general)).toEqual([
    ["Ada", "active"],
    ["Cal", "active"],
  ]);
  expect((await eventTypes(deps, owner.auth, general)).at(-1)).toBe("member.added");
});

// fails if: removing a suspended person from the workspace leaves them in the default Room, so that, invited back
// once nothing refuses them, their entry clashes with the participation they never left
it("a person suspended in General leaves it with the workspace, and enters it active when invited back", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const general = await generalOf(deps, owner.auth);
  const sales = await newCollection(deps, owner.auth, "Sales playbook");
  await link(deps, owner.auth, general, sales);
  const first = await acceptsInvite(deps, owner.auth, cal);
  if (!first.auth) throw new Error("the invitee acts in no workspace");

  expect(await removeFromWorkspace(deps, owner.auth, { userId: first.auth.userId })).toEqual({ ok: true, value: null });
  expect((await eventTypes(deps, owner.auth, general)).slice(-2)).toEqual(["member.suspended", "member.removed"]);
  const unlinked = await unlinkCollection(deps, owner.auth, {
    roomId: general,
    eventId: randomUUID(),
    collectionId: sales,
  });
  expect(codeOf(unlinked)).toBe("ok");
  const second = await acceptsInvite(deps, owner.auth, cal);

  expect(codeOf(second.accepted)).toBe("ok");
  expect(await memberStatuses(deps, owner.auth, general)).toEqual([
    ["Ada", "active"],
    ["Cal", "active"],
  ]);
});
