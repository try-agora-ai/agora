import { randomUUID } from "node:crypto";
import { toPublicId } from "@agora/contracts";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { ATLAS, memberOfRoom } from "../../testing/runs.ts";
import { archiveAgent, createAgent } from "../agents/index.ts";
import { changeMemberRole, createRoom, findAccessRequest, postMessage } from "../rooms/index.ts";
import { createCollection } from "./create-collection.ts";
import { grantAccess } from "./grant-access.ts";
import { removeCollection } from "./remove-collection.ts";
import { requestAccess } from "./request-access.ts";
import { requestAgentAccess } from "./request-agent-access.ts";

// #959: the admin of a Room asks the Owners for the access of the members who keep an agent out of it (ADR-0082).

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const eve = { subject: "google-eve", email: "eve@acme.test", name: "Eve" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const linus = { subject: "google-linus", email: "linus@acme.test", name: "Linus" };
const cal = { subject: "google-cal", email: "cal@acme.test", name: "Cal" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };

// A word only a message of the Room carries: an email or a log line with it leaked the Room's content.
const CANARY = "tangerine-7731";

/**
 * Acme, of Ada and Eve (Owners) and Cal (a member outside the Room). Ada's Room "People ops" has Grace (reads People)
 * and Linus (does not); a message there carries the canary. HR knows People; Atlas knows nothing.
 */
async function peopleOps(deps: TestDeps) {
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  await personIn(deps, owner.workspaceId, eve, "owner");
  const stranger = await personIn(deps, owner.workspaceId, cal, "member");
  const people = await createCollection(deps, owner, { name: "People", items: [] });
  if (!people.ok) throw new Error(people.error.code);
  const room = await createRoom(deps, owner, { name: "People ops" });
  if (!room.ok) throw new Error(room.error.code);
  const reader = await memberOfRoom(deps, owner, room.value.id, grace);
  await grantAccess(deps, owner, { collectionId: people.value.id, userId: reader.userId });
  const outsider = await memberOfRoom(deps, owner, room.value.id, linus);
  const posted = await postMessage(deps, owner, { roomId: room.value.id, eventId: randomUUID(), text: CANARY });
  if (!posted.ok) throw new Error(posted.error.code);
  const hr = await createAgent(deps, owner, { ...ATLAS, name: "HR assistant", collectionIds: [people.value.id] });
  const atlas = await createAgent(deps, owner, ATLAS);
  if (!hr.ok || !atlas.ok) throw new Error("agents not created");
  return {
    owner,
    reader,
    outsider,
    stranger: stranger.auth,
    roomId: room.value.id,
    peopleId: people.value.id,
    hr: hr.value.id,
    atlas: atlas.value.id,
  };
}

const ask = (
  deps: TestDeps,
  actor: AuthContext,
  input: { roomId: string; agentId: string; userId: string },
  eventId = randomUUID(),
) => requestAccess(deps, actor, { ...input, eventId });

const codeOf = (result: { ok: boolean; error?: { code: string } }) => (result.ok ? "ok" : result.error?.code);

// fails if: the request asks for the Room's Collections instead of the agent's, an Owner misses the email, the email
// misses the member, the agent or the Collection's Access link, carries a message of the Room, or is not audited
it("the admin asks each Owner for what the agent knows and the member lacks, without the Room's messages", async () => {
  const deps = makeTestDeps();
  const { owner, outsider, roomId, peopleId, hr } = await peopleOps(deps);
  const eventId = randomUUID();

  expect(await ask(deps, owner, { roomId, agentId: hr, userId: outsider.userId }, eventId)).toEqual({
    ok: true,
    value: { collections: [{ collectionId: peopleId, name: "People" }], resent: false },
  });

  expect(deps.mailer.sent.map((email) => [email.kind, email.to])).toEqual([
    ["access_request", "ada@acme.test"],
    ["access_request", "eve@acme.test"],
  ]);
  const [email] = deps.mailer.sent;
  expect(email?.subject).toBe("Ada asks you to give Linus access to what HR assistant knows");
  expect(email?.text).toBe(
    [
      "Ada, an admin on Ágora, wants to add the agent HR assistant to the Room People ops.",
      "Linus is in the Room and can't read all it knows. Linus needs access to:",
      "",
      `- People: http://web.test/library/collections/${toPublicId("collection", peopleId)}`,
      "",
      "Open each Collection and give access in Access. Then the admin can add HR assistant.",
    ].join("\n"),
  );
  expect(deps.mailer.sent.some((sent) => `${sent.subject}${sent.text}`.includes(CANARY))).toBe(false);
  expect(await findAccessRequest(deps.db, owner, eventId)).toEqual([
    { roomId, agentId: hr, subjectId: outsider.userId, collectionId: peopleId },
  ]);
  expect(deps.logger.lines.find((line) => line.msg === "access requested")?.agentId).toBe(toPublicId("agent", hr));
  const logged = JSON.stringify(deps.logger.lines);
  for (const content of [CANARY, "People", "Linus", "HR assistant"]) expect(logged).not.toContain(content);
});

// fails if: a resend of the same request emails the Owners again or writes it twice
it("a resend of the same eventId for the agent emails nobody again", async () => {
  const deps = makeTestDeps();
  const { owner, outsider, roomId, peopleId, hr } = await peopleOps(deps);
  const eventId = randomUUID();
  const input = { roomId, agentId: hr, userId: outsider.userId };
  expect(codeOf(await ask(deps, owner, input, eventId))).toBe("ok");

  expect(await ask(deps, owner, input, eventId)).toEqual({
    ok: true,
    value: { collections: [{ collectionId: peopleId, name: "People" }], resent: true },
  });
  expect(deps.mailer.sent).toHaveLength(2);
});

// fails if: a member who reads what the agent knows, or any member for an agent without Collections, is asked for
it("a member who reads what the agent knows, or an agent that knows nothing, has nothing to request", async () => {
  const deps = makeTestDeps();
  const { owner, reader, outsider, roomId, hr, atlas } = await peopleOps(deps);

  expect(codeOf(await ask(deps, owner, { roomId, agentId: hr, userId: reader.userId }))).toBe("nothing_to_request");
  expect(codeOf(await ask(deps, owner, { roomId, agentId: atlas, userId: outsider.userId }))).toBe(
    "nothing_to_request",
  );
  expect(deps.mailer.sent).toEqual([]);
});

// fails if: the admin asks for someone who is not an active member of the Room, as if they kept the agent out
it("a person of the workspace outside the Room is not found", async () => {
  const deps = makeTestDeps();
  const { owner, stranger, roomId, hr } = await peopleOps(deps);

  expect(codeOf(await ask(deps, owner, { roomId, agentId: hr, userId: stranger.userId }))).toBe("person_not_found");
  expect(deps.mailer.sent).toEqual([]);
});

// fails if: a member who is not the admin, someone of another workspace, or an admin who does not see the agent asks;
// or an id that is no agent of the workspace is taken
it("only an admin of the Room who sees the agent asks; the others get the Room or the agent as not found", async () => {
  const deps = makeTestDeps();
  const { owner, reader, outsider, roomId, hr } = await peopleOps(deps);
  const { auth: other } = await ownerOfNewWorkspace(deps, bob, "Globex");
  const own = await createRoom(deps, outsider, { name: "Linus's" });
  if (!own.ok) throw new Error(own.error.code);
  const userId = outsider.userId;

  expect(codeOf(await ask(deps, reader, { roomId, agentId: hr, userId }))).toBe("not_room_admin");
  expect(codeOf(await ask(deps, other, { roomId, agentId: hr, userId }))).toBe("room_not_found");
  expect(codeOf(await ask(deps, outsider, { roomId: own.value.id, agentId: hr, userId }))).toBe("agent_not_found");
  expect(codeOf(await ask(deps, owner, { roomId, agentId: roomId, userId }))).toBe("agent_not_found");
  expect(deps.mailer.sent).toEqual([]);
});

// fails if: an agent of another workspace is asked for from a Room of this one
it("two workspaces: an agent of another workspace is not found", async () => {
  const deps = makeTestDeps();
  const { outsider, roomId, owner } = await peopleOps(deps);
  const { auth: other } = await ownerOfNewWorkspace(deps, bob, "Globex");
  const theirs = await createAgent(deps, other, ATLAS);
  if (!theirs.ok) throw new Error(theirs.error.code);

  expect(codeOf(await ask(deps, owner, { roomId, agentId: theirs.value.id, userId: outsider.userId }))).toBe(
    "agent_not_found",
  );
  expect(deps.mailer.sent).toEqual([]);
});

// fails if: a Collection removed while the agent was archived is asked for
it("a Collection removed while the agent was archived is not asked for", async () => {
  const deps = makeTestDeps();
  const { owner, outsider, roomId, peopleId, hr } = await peopleOps(deps);
  expect((await archiveAgent(deps, owner, hr)).ok).toBe(true);
  expect((await removeCollection(deps, owner, peopleId)).ok).toBe(true);

  expect(codeOf(await ask(deps, owner, { roomId, agentId: hr, userId: outsider.userId }))).toBe("nothing_to_request");
});

// fails if: an admin who reads what the agent knows by a grant, not as an Owner, cannot ask for the others
it("an admin who reads the agent's knowledge by a grant asks for a member who does not", async () => {
  const deps = makeTestDeps();
  const { owner, reader, outsider, roomId, peopleId, hr } = await peopleOps(deps);
  const promoted = await changeMemberRole(deps, owner, {
    roomId,
    eventId: randomUUID(),
    userId: reader.userId,
    role: "admin",
  });
  if (!promoted.ok) throw new Error(promoted.error.code);

  expect(await ask(deps, reader, { roomId, agentId: hr, userId: outsider.userId })).toEqual({
    ok: true,
    value: { collections: [{ collectionId: peopleId, name: "People" }], resent: false },
  });
});

// fails if: another admin of the Room who sends the eventId of a request learns the Collections it asked for, or
// emails the Owners again (#959, review N2)
it("another admin sending the eventId of a request gets a conflict, without its Collections", async () => {
  const deps = makeTestDeps();
  const { owner, reader, outsider, roomId, hr } = await peopleOps(deps);
  const promoted = await changeMemberRole(deps, owner, {
    roomId,
    eventId: randomUUID(),
    userId: reader.userId,
    role: "admin",
  });
  if (!promoted.ok) throw new Error(promoted.error.code);
  const eventId = randomUUID();
  const input = { roomId, agentId: hr, userId: outsider.userId };
  expect(codeOf(await ask(deps, owner, input, eventId))).toBe("ok");

  expect(await ask(deps, reader, input, eventId)).toEqual({ ok: false, error: { code: "event_id_conflict" } });
  expect(deps.mailer.sent).toHaveLength(2);
});

// fails if: the eventId of a request for an agent, sent for another agent or for the Room's entry, answers as a resend
// with the first request's Collections instead of a conflict (#968: the audit kept the Room or the agent, not both)
it("the eventId of a request for an agent, sent for another agent or without one, is a conflict", async () => {
  const deps = makeTestDeps();
  const { owner, outsider, roomId, hr, atlas } = await peopleOps(deps);
  const eventId = randomUUID();
  expect(codeOf(await ask(deps, owner, { roomId, agentId: hr, userId: outsider.userId }, eventId))).toBe("ok");

  expect(await ask(deps, owner, { roomId, agentId: atlas, userId: outsider.userId }, eventId)).toEqual({
    ok: false,
    error: { code: "event_id_conflict" },
  });
  expect(await requestAccess(deps, owner, { roomId, eventId, userId: outsider.userId })).toEqual({
    ok: false,
    error: { code: "event_id_conflict" },
  });
  expect(deps.mailer.sent).toHaveLength(2);
});

// fails if: the member an admin asked for, or the admin, reuses the admin's eventId for their own request for the
// agent, and gets it as a resend of the admin's instead of a conflict (#968, review: the audit keeps both now)
it("the member, or the admin, reusing the eventId of the admin's request for the agent, for themself, gets a conflict", async () => {
  const deps = makeTestDeps();
  const { owner, outsider, roomId, hr } = await peopleOps(deps);
  const eventId = randomUUID();
  expect(codeOf(await ask(deps, owner, { roomId, agentId: hr, userId: outsider.userId }, eventId))).toBe("ok");

  expect(await requestAgentAccess(deps, outsider, { agentId: hr, eventId })).toEqual({
    ok: false,
    error: { code: "event_id_conflict" },
  });
  // The admin reusing it for themself: their request, but for another person.
  expect(await requestAgentAccess(deps, owner, { agentId: hr, eventId })).toEqual({
    ok: false,
    error: { code: "event_id_conflict" },
  });
  expect(deps.mailer.sent).toHaveLength(2);
});
