import { randomUUID } from "node:crypto";
import { toPublicId } from "@agora/contracts";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { ATLAS } from "../../testing/runs.ts";
import { createAgent } from "../agents/index.ts";
import { createRoom, findAccessRequest } from "../rooms/index.ts";
import { createCollection } from "./create-collection.ts";
import { grantAccess } from "./grant-access.ts";
import { linkCollection } from "./link-collection.ts";
import { removeCollection } from "./remove-collection.ts";
import { requestAccess } from "./request-access.ts";
import { requestAgentAccess } from "./request-agent-access.ts";

// #756 (ADR-0082): a person asks the Owners, for themself, for the access to the Collections of an agent they lack.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const eve = { subject: "google-eve", email: "eve@acme.test", name: "Eve" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const cal = { subject: "google-cal", email: "cal@acme.test", name: "Cal" };
const zed = { subject: "google-zed", email: "zed@globex.test", name: "Zed" };

async function newCollection(deps: TestDeps, owner: AuthContext, name: string) {
  const created = await createCollection(deps, owner, { name, items: [] });
  if (!created.ok) throw new Error(created.error.code);
  return created.value.id;
}

/**
 * Ada and Eve own the workspace. Atlas knows Sales playbook and Pricing; Bea, a member, reads Sales playbook only; Cal,
 * a member, reads neither.
 */
async function scenario(deps: TestDeps) {
  const owner = (await ownerOfNewWorkspace(deps, ada)).auth;
  await personIn(deps, owner.workspaceId, eve, "owner");
  const reader = (await personIn(deps, owner.workspaceId, bea, "member")).auth;
  const stranger = (await personIn(deps, owner.workspaceId, cal, "member")).auth;
  const sales = await newCollection(deps, owner, "Sales playbook");
  const pricing = await newCollection(deps, owner, "Pricing");
  const granted = await grantAccess(deps, owner, { collectionId: sales, userId: reader.userId });
  if (!granted.ok) throw new Error(granted.error.code);
  const created = await createAgent(deps, owner, { ...ATLAS, collectionIds: [sales, pricing] });
  if (!created.ok) throw new Error(created.error.code);
  return { owner, reader, stranger, sales, pricing, agentId: created.value.id };
}

const ask = (deps: TestDeps, auth: AuthContext, agentId: string, eventId = randomUUID()) =>
  requestAgentAccess(deps, auth, { agentId, eventId });

// fails if: the request asks for a Collection the person reads, names to the person one they do not read, an Owner's
// email leaves out a Collection, or the request is not in the log of audit, with its agent and without a Room
it("a member who reads none of the agent's Collections asks for both; the Owners' email names them, the answer counts", async () => {
  const deps = makeTestDeps();
  const { stranger, sales, pricing, agentId } = await scenario(deps);
  const eventId = randomUUID();

  expect(await ask(deps, stranger, agentId, eventId)).toEqual({ ok: true, value: { requested: 2, resent: false } });

  expect(deps.mailer.sent.map((email) => [email.kind, email.to])).toEqual([
    ["access_request", "ada@acme.test"],
    ["access_request", "eve@acme.test"],
  ]);
  const [email] = deps.mailer.sent;
  expect(email?.subject).toBe(`Cal asks you for access to what ${ATLAS.name} knows`);
  const link = (id: string) => `http://web.test/library/collections/${toPublicId("collection", id)}`;
  const listed = [
    ["Sales playbook", sales],
    ["Pricing", pricing],
  ].toSorted(([, a], [, b]) => (a ?? "").localeCompare(b ?? ""));
  expect(email?.text).toBe(
    [
      `Cal wants to use the agent ${ATLAS.name} on Ágora, and can't read all it knows.`,
      "Cal needs access to:",
      "",
      ...listed.map(([name, id]) => `- ${name}: ${link(id ?? "")}`),
      "",
      "Open each Collection and give access in Access.",
    ].join("\n"),
  );
  // ADR-0014: ids and counts only, never a Collection's name.
  expect(deps.logger.lines.filter((line) => line.msg === "agent access requested")).toEqual([
    expect.objectContaining({
      agentId: toPublicId("agent", agentId),
      actorId: toPublicId("user", stranger.userId),
      workspaceId: toPublicId("workspace", stranger.workspaceId),
      collectionCount: 2,
      ownerCount: 2,
      emailsSent: 2,
    }),
  ]);
  const logged = JSON.stringify(deps.logger.lines);
  for (const name of ["Sales playbook", "Pricing"]) expect(logged).not.toContain(name);
  expect(
    (await findAccessRequest(deps.db, stranger, eventId)).toSorted((a, b) =>
      a.collectionId.localeCompare(b.collectionId),
    ),
  ).toEqual(
    [sales, pricing]
      .sort()
      .map((collectionId) => ({ roomId: null, agentId, subjectId: stranger.userId, collectionId })),
  );
});

// fails if: a member is asked access for a Collection they already read, or the Owners learn of it
it("a member who reads one of the agent's Collections asks only for the other", async () => {
  const deps = makeTestDeps();
  const { reader, pricing, agentId } = await scenario(deps);
  const eventId = randomUUID();

  expect(await ask(deps, reader, agentId, eventId)).toEqual({ ok: true, value: { requested: 1, resent: false } });

  expect(deps.mailer.sent[0]?.text).toContain("Pricing");
  expect(deps.mailer.sent[0]?.text).not.toContain("Sales playbook");
  expect((await findAccessRequest(deps.db, reader, eventId)).map((entry) => entry.collectionId)).toEqual([pricing]);
});

// fails if: a resend of the same eventId emails the Owners again or writes the request twice
it("a resend of the same eventId emails nobody again", async () => {
  const deps = makeTestDeps();
  const { stranger, agentId } = await scenario(deps);
  const eventId = randomUUID();
  await ask(deps, stranger, agentId, eventId);

  expect(await ask(deps, stranger, agentId, eventId)).toEqual({ ok: true, value: { requested: 2, resent: true } });

  expect(deps.mailer.sent).toHaveLength(2);
  expect(await findAccessRequest(deps.db, stranger, eventId)).toHaveLength(2);
});

// fails if: an eventId of another request, of another person, of another agent or of a Room's entry, is taken as a
// resend of this one
it("an eventId of another person, agent or kind of request is a conflict", async () => {
  const deps = makeTestDeps();
  const { owner, reader, stranger, sales, agentId } = await scenario(deps);
  const eventId = randomUUID();
  await ask(deps, stranger, agentId, eventId);
  const other = await createAgent(deps, owner, { ...ATLAS, name: "Scout", collectionIds: [sales] });
  if (!other.ok) throw new Error(other.error.code);
  const conflict = { ok: false, error: { code: "event_id_conflict" } };

  expect(await ask(deps, reader, agentId, eventId)).toEqual(conflict);
  expect(await ask(deps, stranger, other.value.id, eventId)).toEqual(conflict);
  // A request of a Room's entry, by its admin, with an eventId the agent's request then sends again.
  const room = await createRoom(deps, owner, { name: "Launch" });
  if (!room.ok) throw new Error(room.error.code);
  const linked = await linkCollection(deps, owner, {
    roomId: room.value.id,
    eventId: randomUUID(),
    collectionId: sales,
  });
  if (!linked.ok) throw new Error(linked.error.code);
  const roomEventId = randomUUID();
  const asked = await requestAccess(deps, owner, {
    roomId: room.value.id,
    eventId: roomEventId,
    userId: stranger.userId,
  });
  expect(asked.ok).toBe(true);
  expect(await ask(deps, stranger, agentId, roomEventId)).toEqual(conflict);
  expect(await requestAccess(deps, owner, { roomId: room.value.id, eventId, userId: stranger.userId })).toEqual(
    conflict,
  );
  // The agent's request emailed both Owners; the Room's asked for Sales playbook, which it already asked for (#968).
  expect(deps.mailer.sent).toHaveLength(2);
});

// fails if: someone who reads all the agent knows, or an agent with nothing left to give, sends a request
it("nothing is asked for an Owner, for a person who reads everything, or for Collections removed since", async () => {
  const deps = makeTestDeps();
  const { owner, stranger, sales, pricing, agentId } = await scenario(deps);
  const nothing = { ok: false, error: { code: "nothing_to_request" } };

  expect(await ask(deps, owner, agentId)).toEqual(nothing);
  for (const collectionId of [sales, pricing]) {
    const granted = await grantAccess(deps, owner, { collectionId, userId: stranger.userId });
    if (!granted.ok) throw new Error(granted.error.code);
  }
  expect(await ask(deps, stranger, agentId)).toEqual(nothing);
  const empty = await createAgent(deps, owner, { ...ATLAS, name: "Blank", collectionIds: [] });
  if (!empty.ok) throw new Error(empty.error.code);
  expect(await ask(deps, stranger, empty.value.id)).toEqual(nothing);
  expect(deps.mailer.sent).toEqual([]);
  // A Collection an agent knows is not removed (#754): removing it is refused, so the agent keeps it.
  expect((await removeCollection(deps, owner, sales)).ok).toBe(false);
});

// fails if: a person of another workspace asks access through an agent they cannot see, or learns it exists
it("a person of another workspace gets the agent as not found, and nothing is written", async () => {
  const deps = makeTestDeps();
  const { agentId } = await scenario(deps);
  const outsider = (await ownerOfNewWorkspace(deps, zed, "Globex")).auth;
  const eventId = randomUUID();

  expect(await ask(deps, outsider, agentId, eventId)).toEqual({ ok: false, error: { code: "agent_not_found" } });
  expect(deps.logger.lines.filter((line) => line.msg === "agent access request refused")).toEqual([
    expect.objectContaining({
      agentId: toPublicId("agent", agentId),
      actorId: toPublicId("user", outsider.userId),
      workspaceId: toPublicId("workspace", outsider.workspaceId),
      reason: "agent_not_found",
    }),
  ]);
  expect(await ask(deps, outsider, randomUUID())).toEqual({ ok: false, error: { code: "agent_not_found" } });
  expect(deps.mailer.sent).toEqual([]);
  expect(await findAccessRequest(deps.db, outsider, eventId)).toEqual([]);
});

// fails if: the agent requests open knowledge, omits restricted knowledge, or answers an Owner with an access request
it("a member requests only restricted knowledge while open-only agents need no access request", async () => {
  const deps = makeTestDeps();
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  const { auth: member } = await personIn(deps, owner.workspaceId, bea, "member");
  const { auth: foreign } = await ownerOfNewWorkspace(deps, zed);
  const open = await createCollection(deps, owner, { name: "Policies", audience: "open", items: [] });
  const restricted = await createCollection(deps, owner, { name: "Payroll", items: [] });
  if (!open.ok || !restricted.ok) throw new Error("Collection creation failed");
  const mixed = await createAgent(deps, owner, { ...ATLAS, collectionIds: [open.value.id, restricted.value.id] });
  const publicOnly = await createAgent(deps, owner, {
    ...ATLAS,
    name: "Policies helper",
    collectionIds: [open.value.id],
  });
  if (!mixed.ok || !publicOnly.ok) throw new Error("Agent creation failed");
  const eventId = randomUUID();
  expect(await ask(deps, member, mixed.value.id, eventId)).toEqual({
    ok: true,
    value: { requested: 1, resent: false },
  });
  expect(await findAccessRequest(deps.db, member, eventId)).toEqual([
    { roomId: null, agentId: mixed.value.id, subjectId: member.userId, collectionId: restricted.value.id },
  ]);
  expect(deps.mailer.sent).toHaveLength(1);
  expect(deps.mailer.sent[0]?.text).toContain("Payroll");
  expect(deps.mailer.sent[0]?.text).not.toContain("Policies");
  expect(await ask(deps, member, publicOnly.value.id)).toEqual({ ok: false, error: { code: "nothing_to_request" } });
  expect(await ask(deps, owner, mixed.value.id)).toEqual({ ok: false, error: { code: "nothing_to_request" } });
  expect(await ask(deps, foreign, mixed.value.id)).toEqual({ ok: false, error: { code: "agent_not_found" } });
  expect((await grantAccess(deps, owner, { collectionId: restricted.value.id, userId: member.userId })).ok).toBe(true);
  expect(await ask(deps, member, mixed.value.id)).toEqual({ ok: false, error: { code: "nothing_to_request" } });
});

// fails if: a person's new request for Collections already asked for, under another eventId, emails the Owners again,
// or the email of a request names a Collection already asked for (#968)
it("a new request names to the Owners only the Collections not already asked for, and none emails nobody", async () => {
  const deps = makeTestDeps();
  const { owner, stranger, pricing, agentId } = await scenario(deps);
  const pricer = await createAgent(deps, owner, { ...ATLAS, name: "Pricer", collectionIds: [pricing] });
  if (!pricer.ok) throw new Error(pricer.error.code);
  expect(await ask(deps, stranger, pricer.value.id)).toEqual({ ok: true, value: { requested: 1, resent: false } });

  expect(await ask(deps, stranger, agentId)).toEqual({ ok: true, value: { requested: 2, resent: false } });
  expect(await ask(deps, stranger, agentId)).toEqual({ ok: true, value: { requested: 2, resent: false } });
  expect(
    deps.mailer.sent.map((email) => [email.to, email.text.includes("Pricing"), email.text.includes("Sales")]),
  ).toEqual([
    ["ada@acme.test", true, false],
    ["eve@acme.test", true, false],
    ["ada@acme.test", false, true],
    ["eve@acme.test", false, true],
  ]);
});

// fails if: a request expires before seven days, or a new request at or after seven days emails nobody
it.each([
  ["2026-01-07T00:00:00.000Z", 2],
  ["2026-01-07T23:59:59.999Z", 2],
  ["2026-01-08T00:00:00.000Z", 4],
  ["2026-01-09T00:00:00.000Z", 4],
])("an agent access request made on January 1 followed by a request at %s sends %i emails", async (later, emails) => {
  let now = new Date("2026-01-01T00:00:00.000Z");
  const deps = makeTestDeps({ clock: { now: () => now } });
  const { stranger, agentId } = await scenario(deps);
  expect(await ask(deps, stranger, agentId)).toEqual({ ok: true, value: { requested: 2, resent: false } });
  expect(deps.mailer.sent).toHaveLength(2);

  now = new Date(later);
  expect(await ask(deps, stranger, agentId)).toEqual({ ok: true, value: { requested: 2, resent: false } });
  expect(deps.mailer.sent).toHaveLength(emails);
});

// fails if: a person asks past 20 times in an hour, or the limit counts one person's asks for another
it("past 20 asks in an hour, a person gets rate_limited, and another person does not", async () => {
  const deps = makeTestDeps();
  const { reader, stranger, agentId } = await scenario(deps);
  const eventId = randomUUID();
  for (let time = 0; time < 20; time += 1) expect((await ask(deps, stranger, agentId, eventId)).ok).toBe(true);

  const limited = await ask(deps, stranger, agentId, eventId);
  if (limited.ok || limited.error.code !== "rate_limited") throw new Error("the 21st ask was not limited");
  expect(limited.error.retryAfterSeconds).toBeGreaterThan(3500);
  expect(
    deps.logger.lines.filter((line) => line.msg === "agent access request refused").map((line) => line.reason),
  ).toEqual(["rate_limited"]);
  expect(await ask(deps, reader, agentId)).toEqual({ ok: true, value: { requested: 1, resent: false } });
});
