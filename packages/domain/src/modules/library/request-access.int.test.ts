import { randomUUID } from "node:crypto";
import { toPublicId } from "@agora/contracts";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { holdingPerson, holdingRoom, startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { addRoomMember, createRoom, findAccessRequest, postMessage } from "../rooms/index.ts";
import { createCollection } from "./create-collection.ts";
import { entryAccess } from "./entry-requirement.ts";
import { grantAccess } from "./grant-access.ts";
import { linkCollection } from "./link-collection.ts";
import { requestAccess } from "./request-access.ts";
import { revokeAccess } from "./revoke-access.ts";

// #303 (P6): an admin of the Room asks the Owners, by email, for a person's access to the Collections it requires.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const cal = { subject: "google-cal", email: "cal@acme.test", name: "Cal" };
const eve = { subject: "google-eve", email: "eve@acme.test", name: "Eve" };
const flo = { subject: "google-flo", email: "flo@acme.test", name: "Flo" };

// A word only a message of the Room carries: an email or a log line with it leaked the Room's content.
const CANARY = "tangerine-7731";

async function newCollection(deps: TestDeps, owner: AuthContext, name: string) {
  const created = await createCollection(deps, owner, { name, items: [] });
  if (!created.ok) throw new Error(created.error.code);
  return created.value.id;
}

async function grant(deps: TestDeps, owner: AuthContext, collectionId: string, person: AuthContext) {
  const granted = await grantAccess(deps, owner, { collectionId, userId: person.userId });
  if (!granted.ok) throw new Error(granted.error.code);
}

/**
 * Ada and Eve own the workspace; Bea, a member with a grant to Sales playbook, is the admin of Launch, which uses it
 * and where a message carries the canary. Cal is in the workspace with no grant and Flo, a member of Launch.
 */
async function scenario(deps: TestDeps) {
  const owner = await ownerOfNewWorkspace(deps, ada);
  const secondOwner = await personIn(deps, owner.auth.workspaceId, eve, "owner");
  const admin = await personIn(deps, owner.auth.workspaceId, bea, "member");
  const person = await personIn(deps, owner.auth.workspaceId, cal, "member");
  const member = await personIn(deps, owner.auth.workspaceId, flo, "member");
  const sales = await newCollection(deps, owner.auth, "Sales playbook");
  for (const someone of [admin, member]) await grant(deps, owner.auth, sales, someone.auth);
  const room = await createRoom(deps, admin.auth, { name: "Launch" });
  if (!room.ok) throw new Error(room.error.code);
  const roomId = room.value.id;
  const added = await addRoomMember(
    deps,
    admin.auth,
    { roomId, eventId: randomUUID(), userId: member.auth.userId },
    entryAccess,
  );
  if (!added.ok) throw new Error(added.error.code);
  const linked = await linkCollection(deps, admin.auth, { roomId, eventId: randomUUID(), collectionId: sales });
  if (!linked.ok) throw new Error(linked.error.code);
  const posted = await postMessage(deps, admin.auth, { roomId, eventId: randomUUID(), text: `The ${CANARY} deck` });
  if (!posted.ok) throw new Error(posted.error.code);
  return { ada: owner.auth, eve: secondOwner.auth, bea: admin.auth, cal: person.auth, flo: member.auth, roomId, sales };
}

const request = (deps: TestDeps, actor: AuthContext, roomId: string, person: AuthContext, eventId = randomUUID()) =>
  requestAccess(deps, actor, { roomId, eventId, userId: person.userId });

const codeOf = (result: { ok: boolean; error?: { code: string } }) => (result.ok ? "ok" : result.error?.code);

// fails if: an Owner is left without the email, the email misses the person, the Room, a Collection or its Access
// link, it carries a message of the Room, or the request is not in the log of audit
it("an access request emails each Owner the person, the Room and the Collections, and is written to the audit log", async () => {
  const deps = makeTestDeps();
  const { bea, cal, roomId, sales } = await scenario(deps);
  const eventId = randomUUID();

  expect(await request(deps, bea, roomId, cal, eventId)).toEqual({
    ok: true,
    value: { collections: [{ collectionId: sales, name: "Sales playbook" }], resent: false },
  });

  expect(deps.mailer.sent.map((email) => [email.kind, email.to])).toEqual([
    ["access_request", "ada@acme.test"],
    ["access_request", "eve@acme.test"],
  ]);
  const [email] = deps.mailer.sent;
  expect(email?.subject).toBe("Bea asks you to give Cal access to join Launch");
  expect(email?.text).toBe(
    [
      "Bea, an admin of the Room Launch on Ágora, wants to add Cal to it.",
      "Cal can join once they have access to:",
      "",
      `- Sales playbook: http://web.test/library/collections/${toPublicId("collection", sales)}`,
      "",
      "Open each Collection and give access in Access. Then the admin can add them.",
    ].join("\n"),
  );
  // #959: a request for the Room's entry names no agent.
  expect(deps.logger.lines.find((line) => line.msg === "access requested")).not.toHaveProperty("agentId");
  expect(deps.mailer.sent.some((sent) => `${sent.subject}${sent.text}`.includes(CANARY))).toBe(false);
  expect(await findAccessRequest(deps.db, bea, eventId)).toEqual([
    { roomId, agentId: null, subjectId: cal.userId, collectionId: sales },
  ]);
});

// fails if: a resend of the same request emails the Owners again, or writes the request twice
it("a resend of the same eventId emails nobody again", async () => {
  const deps = makeTestDeps();
  const { bea, cal, roomId, sales } = await scenario(deps);
  const eventId = randomUUID();
  expect(codeOf(await request(deps, bea, roomId, cal, eventId))).toBe("ok");

  expect(await request(deps, bea, roomId, cal, eventId)).toEqual({
    ok: true,
    value: { collections: [{ collectionId: sales, name: "Sales playbook" }], resent: true },
  });
  expect(deps.mailer.sent).toHaveLength(2);
  expect(await findAccessRequest(deps.db, bea, eventId)).toHaveLength(1);
});

// fails if: the same eventId sent twice at once, both calls past their reads and meeting at the Room's lock, emails
// an Owner twice or fails one of them
it("the same eventId sent twice at once emails each Owner once", async () => {
  const deps = makeTestDeps();
  const { bea, cal, roomId } = await scenario(deps);
  const eventId = randomUUID();

  const [first, second] = await holdingRoom(roomId, async () => [
    await startAndWait(1, () => request(deps, bea, roomId, cal, eventId)),
    await startAndWait(2, () => request(deps, bea, roomId, cal, eventId)),
  ]);

  expect([codeOf(await first.pending), codeOf(await second.pending)]).toEqual(["ok", "ok"]);
  expect(deps.mailer.sent.map((email) => email.to).sort()).toEqual(["ada@acme.test", "eve@acme.test"]);
});

// fails if: the eventId of one request answers a request for someone else as a resend, emailing nobody about them
it("an eventId already used for another request is refused", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, roomId } = await scenario(deps);
  const gus = await personIn(
    deps,
    ada.workspaceId,
    { subject: "google-gus", email: "gus@acme.test", name: "Gus" },
    "member",
  );
  const eventId = randomUUID();
  expect(codeOf(await request(deps, bea, roomId, cal, eventId))).toBe("ok");

  expect(codeOf(await request(deps, bea, roomId, gus.auth, eventId))).toBe("event_id_conflict");
  expect(deps.mailer.sent).toHaveLength(2);
});

/** A second Room of Bea's that uses `collectionId`, a Collection Bea reads. */
async function secondRoom(deps: TestDeps, admin: AuthContext, collectionId: string) {
  const room = await createRoom(deps, admin, { name: "Renewals" });
  if (!room.ok) throw new Error(room.error.code);
  const linked = await linkCollection(deps, admin, { roomId: room.value.id, eventId: randomUUID(), collectionId });
  if (!linked.ok) throw new Error(linked.error.code);
  return room.value.id;
}

// fails if: one eventId sent at once for the same person in two Rooms, each past its Room's lock and its look-up of
// the eventId, is written for both Rooms and emails the Owners twice, or ends in an error instead of
// event_id_conflict, whether the Rooms use the same Collection or different ones (ADR-0053)
it.each([
  ["the same Collection", false],
  ["different Collections", true],
])(
  "one eventId sent at once for two Rooms with %s is taken once, and the other gets event_id_conflict",
  async (_, distinct) => {
    const deps = makeTestDeps();
    const { ada, bea, cal, roomId, sales } = await scenario(deps);
    const pricing = await newCollection(deps, ada, "Pricing");
    await grant(deps, ada, pricing, bea);
    const otherRoomId = await secondRoom(deps, bea, distinct ? pricing : sales);
    const eventId = randomUUID();

    const [first, second] = await holdingPerson(cal, async () => [
      await startAndWait(1, () => request(deps, bea, roomId, cal, eventId)),
      await startAndWait(2, () => request(deps, bea, otherRoomId, cal, eventId)),
    ]);

    expect([codeOf(await first.pending), codeOf(await second.pending)]).toEqual(["ok", "event_id_conflict"]);
    expect(deps.mailer.sent.map((email) => email.to).sort()).toEqual(["ada@acme.test", "eve@acme.test"]);
    expect(await findAccessRequest(deps.db, bea, eventId)).toEqual([
      { roomId, agentId: null, subjectId: cal.userId, collectionId: sales },
    ]);
  },
);

// fails if: a member who is not an admin of the Room asks for access, or a person who does not read the Room learns
// that it exists; or either of them emails the Owners
it("a member of the Room who is not its admin gets not_room_admin, and a person who does not read it room_not_found", async () => {
  const deps = makeTestDeps();
  const { ada, cal, flo, roomId } = await scenario(deps);
  const outsider = await ownerOfNewWorkspace(
    deps,
    { subject: "google-hal", email: "hal@globex.test", name: "Hal" },
    "Globex",
  );

  expect(codeOf(await request(deps, flo, roomId, cal))).toBe("not_room_admin");
  expect(codeOf(await request(deps, cal, roomId, cal))).toBe("room_not_found");
  expect(codeOf(await request(deps, outsider.auth, roomId, cal))).toBe("room_not_found");
  // An Owner reads the Room without being in it, and grants the access instead of asking for it.
  expect(codeOf(await request(deps, ada, roomId, cal))).toBe("not_room_admin");
  expect(deps.mailer.sent).toEqual([]);
});

// fails if: a request for someone who already reads every Collection of the Room emails the Owners, or a request for
// a person outside the workspace is taken
it("a request for a person who lacks nothing, or who is not in the workspace, emails nobody", async () => {
  const deps = makeTestDeps();
  const { bea, flo, roomId } = await scenario(deps);
  const stranger = await ownerOfNewWorkspace(
    deps,
    { subject: "google-ivy", email: "ivy@globex.test", name: "Ivy" },
    "Globex",
  );

  expect(codeOf(await request(deps, bea, roomId, flo))).toBe("nothing_to_request");
  expect(codeOf(await request(deps, bea, roomId, stranger.auth))).toBe("person_not_found");
  expect(deps.mailer.sent).toEqual([]);
});

// fails if: a request in one workspace emails an Owner of another
it("two workspaces: a request in one never emails the Owners of the other", async () => {
  const deps = makeTestDeps();
  const { bea, cal, roomId } = await scenario(deps);
  await ownerOfNewWorkspace(deps, { subject: "google-jon", email: "jon@globex.test", name: "Jon" }, "Globex");

  expect(codeOf(await request(deps, bea, roomId, cal))).toBe("ok");
  expect(deps.mailer.sent.map((email) => email.to)).toEqual(["ada@acme.test", "eve@acme.test"]);
});

// #968: a request for a person and a Collection still open emails nobody again, under another eventId too.

// fails if: a second request for the same person and Collection, with a new eventId, emails the Owners again, or is
// not written to the log of audit
it("a new request for a person whose request for the Collection is still open emails nobody", async () => {
  const deps = makeTestDeps();
  const { bea, cal, roomId, sales } = await scenario(deps);
  expect(codeOf(await request(deps, bea, roomId, cal))).toBe("ok");
  const eventId = randomUUID();

  expect(await request(deps, bea, roomId, cal, eventId)).toEqual({
    ok: true,
    value: { collections: [{ collectionId: sales, name: "Sales playbook" }], resent: false },
  });
  expect(deps.mailer.sent).toHaveLength(2);
  expect(await findAccessRequest(deps.db, bea, eventId)).toEqual([
    { roomId, agentId: null, subjectId: cal.userId, collectionId: sales },
  ]);
});

// fails if: a request expires before seven days, or a new request at or after seven days emails nobody
it.each([
  ["2026-01-07T00:00:00.000Z", 2],
  ["2026-01-07T23:59:59.999Z", 2],
  ["2026-01-08T00:00:00.000Z", 4],
  ["2026-01-09T00:00:00.000Z", 4],
])("a Room access request made on January 1 followed by a request at %s sends %i emails", async (later, emails) => {
  let now = new Date("2026-01-01T00:00:00.000Z");
  const deps = makeTestDeps({ clock: { now: () => now } });
  const { bea, cal, roomId } = await scenario(deps);
  expect(codeOf(await request(deps, bea, roomId, cal))).toBe("ok");
  expect(deps.mailer.sent).toHaveLength(2);

  now = new Date(later);
  expect(codeOf(await request(deps, bea, roomId, cal))).toBe("ok");
  expect(deps.mailer.sent).toHaveLength(emails);
});

// fails if: the email of a request names a Collection the Owners were already asked for, or leaves out a new one
it("a request names to the Owners only the Collections not already asked for", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, flo, roomId } = await scenario(deps);
  expect(codeOf(await request(deps, bea, roomId, cal))).toBe("ok");
  const pricing = await newCollection(deps, ada, "Pricing");
  for (const reader of [bea, flo]) await grant(deps, ada, pricing, reader);
  const linked = await linkCollection(deps, bea, { roomId, eventId: randomUUID(), collectionId: pricing });
  if (!linked.ok) throw new Error(linked.error.code);

  expect(codeOf(await request(deps, bea, roomId, cal))).toBe("ok");
  expect(deps.mailer.sent.map((email) => [email.to, email.text.includes("Sales playbook")])).toEqual([
    ["ada@acme.test", true],
    ["eve@acme.test", true],
    ["ada@acme.test", false],
    ["eve@acme.test", false],
  ]);
  expect(deps.mailer.sent[2]?.text).toContain(`- Pricing: http://web.test/library/collections/`);
});

// fails if: a request asked for before the person's access was revoked keeps a new request from emailing the Owners
it("after the person's access is revoked, a new request emails the Owners again", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, roomId, sales } = await scenario(deps);
  expect(codeOf(await request(deps, bea, roomId, cal))).toBe("ok");
  await grant(deps, ada, sales, cal);
  const revoked = await revokeAccess(deps, ada, { collectionId: sales, userId: cal.userId });
  if (!revoked.ok) throw new Error(revoked.error.code);

  expect(codeOf(await request(deps, bea, roomId, cal))).toBe("ok");
  expect(deps.mailer.sent).toHaveLength(4);
});

// fails if: two requests for the same person at once, from two Rooms and with two eventIds, both past their look-up
// of the open requests, email the Owners twice
it("two requests for the same person at once, from two Rooms, email each Owner once", async () => {
  const deps = makeTestDeps();
  const { bea, cal, roomId, sales } = await scenario(deps);
  const otherRoomId = await secondRoom(deps, bea, sales);

  const [first, second] = await holdingPerson(cal, async () => [
    await startAndWait(1, () => request(deps, bea, roomId, cal)),
    await startAndWait(2, () => request(deps, bea, otherRoomId, cal)),
  ]);

  expect([codeOf(await first.pending), codeOf(await second.pending)]).toEqual(["ok", "ok"]);
  expect(deps.mailer.sent.map((email) => email.to).sort()).toEqual(["ada@acme.test", "eve@acme.test"]);
});

// fails if: a person asks past 20 times in an hour, the limit counts one person's asks for another, or for a person
// of another workspace
it("past 20 asks in an hour, a person gets rate_limited; another person, in this workspace or another, does not", async () => {
  const deps = makeTestDeps();
  const { ada, bea, cal, flo, roomId } = await scenario(deps);
  const eventId = randomUUID();
  for (let ask = 0; ask < 20; ask += 1) expect(codeOf(await request(deps, bea, roomId, cal, eventId))).toBe("ok");

  const limited = await request(deps, bea, roomId, cal, eventId);
  if (limited.ok || limited.error.code !== "rate_limited") throw new Error("the 21st ask was not limited");
  // The rest of the hour the first ask opened.
  expect(limited.error.retryAfterSeconds).toBeGreaterThan(3500);
  expect(codeOf(await request(deps, flo, roomId, cal))).toBe("not_room_admin");
  expect(codeOf(await request(deps, ada, roomId, cal))).toBe("not_room_admin");
  const outsider = await ownerOfNewWorkspace(
    deps,
    { subject: "google-kim", email: "kim@globex.test", name: "Kim" },
    "Globex",
  );
  expect(codeOf(await request(deps, outsider.auth, roomId, cal))).toBe("room_not_found");
  expect(deps.mailer.sent).toHaveLength(2);
  expect(deps.logger.lines.filter((line) => line.msg === "access request refused").map((line) => line.reason)).toEqual([
    "rate_limited",
    "not_room_admin",
    "not_room_admin",
    "room_not_found",
  ]);
});
