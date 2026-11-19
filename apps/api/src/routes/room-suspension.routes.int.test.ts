import {
  AgentResponse,
  CollectionResponse,
  fromPublicId,
  MeResponse,
  Problem,
  RealtimeRoomEnded,
  RealtimeRoomEvent,
  RoomCreatedResponse,
  RoomEvent,
  RoomEventsResponse,
  RoomListResponse,
  RoomResponse,
  WorkspaceResponse,
} from "@agora/contracts";
import { joinWorkspace, makeTestDeps, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";
import { openSse } from "../testing/read-sse.ts";
import { bringInOverHttp } from "../testing/room-knowledge.ts";

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const cal = { subject: "google-cal", email: "cal@acme.test", name: "Cal" };

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;

const json = (session: Headers) => ({ ...Object.fromEntries(session), "content-type": "application/json" });
let counter = 0;
const nextEventId = () => {
  counter += 1;
  return `0199e5c2-7f3a-7b4c-8d5e-${counter.toString().padStart(12, "0")}`;
};

const send = (app: App, session: Headers, method: string, path: string, body?: unknown) =>
  app.request(path, { method, headers: json(session), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

async function userIdOf(app: App, session: Headers): Promise<string> {
  return (await expectJson(await app.request("/me", { headers: session }), 200, MeResponse)).user.id;
}

/**
 * Ada owns Acme and the Collection Sales playbook, with a grant to Bea and to Cal; Bea is the admin of Launch, Cal a
 * member of it, and the Collection is linked to Launch.
 */
async function scenario(app: App, deps: TestDeps) {
  const adaSession = await signIn(deps, "google", ada);
  const workspace = await expectJson(
    await send(app, adaSession, "POST", "/workspaces", { name: "Acme" }),
    201,
    WorkspaceResponse,
  );
  const memberOfAcme = async (account: typeof ada) => {
    const session = await signIn(deps, "google", account);
    await joinWorkspace(deps, session, fromPublicId("workspace", workspace.id) ?? "", "member");
    return { session, userId: await userIdOf(app, session) };
  };
  const admin = await memberOfAcme(bea);
  const member = await memberOfAcme(cal);
  const room = await expectJson(
    await send(app, admin.session, "POST", "/rooms", { name: "Launch" }),
    201,
    RoomCreatedResponse,
  );
  const added = await send(app, admin.session, "POST", `/rooms/${room.id}/members`, {
    eventId: nextEventId(),
    userId: member.userId,
  });
  expect(added.status).toBe(201);
  const collection = await expectJson(
    await send(app, adaSession, "POST", "/collections", { name: "Sales playbook", items: [] }),
    201,
    CollectionResponse,
  );
  for (const person of [admin, member]) {
    const granted = await send(app, adaSession, "PUT", `/collections/${collection.id}/grants/${person.userId}`);
    expect(granted.status).toBe(204);
  }
  const linked = await bringInOverHttp(app, admin.session, room.id, [collection.id]);
  expect(linked.status).toBe(201);
  return { adaSession, admin, member, roomId: room.id, collectionId: collection.id };
}

// fails if: a revoke through the API leaves the member's stream open, delivers them their member.suspended or what
// follows, ends it with another reason, or the admin's stream does not receive member.suspended in its public form
it("a revoke ends the member's stream with suspended, and the admin's stream receives member.suspended", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { adaSession, admin, member, roomId, collectionId } = await scenario(app, deps);
  const theirs = openSse(await app.request(`/realtime?room=${roomId}`, { headers: member.session }));
  const admins = openSse(await app.request(`/realtime?room=${roomId}`, { headers: admin.session }));
  expect((await theirs.events(1))[0]?.event).toBe("ready");
  expect((await admins.events(1))[0]?.event).toBe("ready");

  expect((await send(app, adaSession, "DELETE", `/collections/${collectionId}/grants/${member.userId}`)).status).toBe(
    204,
  );
  const canary = await send(app, admin.session, "POST", `/rooms/${roomId}/messages`, {
    eventId: nextEventId(),
    text: "canary-7f3a",
  });
  await expectJson(canary, 201, RoomEvent);

  const [ended] = await theirs.events(1);
  expect(ended?.event).toBe("room.ended");
  expect(RealtimeRoomEnded.parse(JSON.parse(ended?.data ?? ""))).toEqual({ roomId, reason: "suspended" });
  expect(await theirs.ended()).toBe(true);

  const [suspended, next] = await admins.events(2);
  const event = RealtimeRoomEvent.parse(JSON.parse(suspended?.data ?? "")).event;
  expect({ type: event.type, author: event.author, payload: event.payload }).toEqual({
    type: "member.suspended",
    author: { type: "user", id: await userIdOf(app, adaSession) },
    payload: { userId: member.userId, name: "Cal", collections: [{ collectionId, name: "Sales playbook" }] },
  });
  expect(RealtimeRoomEvent.parse(JSON.parse(next?.data ?? "")).event.payload).toEqual({ text: "canary-7f3a" });
  await admins.close();
});

// fails if: the suspended person's list does not mark the Room, shows more than its id and name, or the Room, its
// log or its page answer anything but 404; or a grant back does not bring them back with member.reinstated
it("the suspended member sees only the Room's name in the list and gets 404 in it, until the grant comes back", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { adaSession, admin, member, roomId, collectionId } = await scenario(app, deps);
  const grant = `/collections/${collectionId}/grants/${member.userId}`;
  expect((await send(app, adaSession, "DELETE", grant)).status).toBe(204);

  const list = await expectJson(await app.request("/rooms", { headers: member.session }), 200, RoomListResponse);
  expect(list.rooms).toEqual([{ id: roomId, name: "Launch", access: "suspended" }]);
  await expectJson(await app.request(`/rooms/${roomId}`, { headers: member.session }), 404, Problem);
  await expectJson(await app.request(`/rooms/${roomId}/events`, { headers: member.session }), 404, Problem);

  expect((await send(app, adaSession, "PUT", grant)).status).toBe(204);

  const again = await expectJson(await app.request("/rooms", { headers: member.session }), 200, RoomListResponse);
  expect(again.rooms.map((room) => [room.name, room.access])).toEqual([["Launch", "member"]]);
  const page = await expectJson(
    await app.request(`/rooms/${roomId}/events`, { headers: admin.session }),
    200,
    RoomEventsResponse,
  );
  expect(page.events.slice(-2).map((event) => event.type)).toEqual(["member.suspended", "member.reinstated"]);
});

// fails if: the Room read by its admin leaves the suspended member out, or does not mark them, so the Members panel
// loses them on the next opening (#310); or the grant back does not mark them active again
it("the Room read by its admin lists the suspended member as suspended, and as active once the grant comes back", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { adaSession, admin, member, roomId, collectionId } = await scenario(app, deps);
  const grant = `/collections/${collectionId}/grants/${member.userId}`;
  // Both joined at the same instant of the test clock: the order between them is not what this test is about.
  const membersNow = async () =>
    (await expectJson(await app.request(`/rooms/${roomId}`, { headers: admin.session }), 200, RoomResponse)).members
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name));

  expect((await send(app, adaSession, "DELETE", grant)).status).toBe(204);
  expect(await membersNow()).toEqual([
    { userId: admin.userId, name: "Bea", photoVersion: null, role: "admin", status: "active" },
    { userId: member.userId, name: "Cal", photoVersion: null, role: "member", status: "suspended" },
  ]);

  expect((await send(app, adaSession, "PUT", grant)).status).toBe(204);
  expect(await membersNow()).toEqual([
    { userId: admin.userId, name: "Bea", photoVersion: null, role: "admin", status: "active" },
    { userId: member.userId, name: "Cal", photoVersion: null, role: "member", status: "active" },
  ]);
});

const lastSeqOf = async (app: App, session: Headers, roomId: string) =>
  (await expectJson(await app.request(`/rooms/${roomId}`, { headers: session }), 200, RoomResponse)).lastSeq;
const postMessage = (app: App, session: Headers, roomId: string, text: string, openedAtSeq?: number) =>
  send(app, session, "POST", `/rooms/${roomId}/messages`, {
    eventId: nextEventId(),
    text,
    ...(openedAtSeq !== undefined && { openedAtSeq }),
  });
const postedTexts = async (app: App, session: Headers, roomId: string) =>
  (
    await expectJson(await app.request(`/rooms/${roomId}/events`, { headers: session }), 200, RoomEventsResponse)
  ).events.flatMap((event) => (event.type === "message.posted" ? [event.payload.text] : []));

// fails if: a message written in an opening of the Room read before the author's suspension is stored once they are
// back, so text written before a suspension is sent after it (#365); or the refusal reaches a message written in an
// opening read after the return, or one sent without `openedAtSeq`
it("a message written in an opening read before the author's suspension is refused after the return", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { adaSession, admin, member, roomId, collectionId } = await scenario(app, deps);
  const opened = await lastSeqOf(app, member.session, roomId);
  const grant = `/collections/${collectionId}/grants/${member.userId}`;
  expect((await send(app, adaSession, "DELETE", grant)).status).toBe(204);
  expect((await send(app, adaSession, "PUT", grant)).status).toBe(204);

  const refused = await expectJson(
    await postMessage(app, member.session, roomId, "written-before-5c1e", opened),
    409,
    Problem,
  );
  expect(refused.code).toBe("suspended_since_opened");

  const reopened = await lastSeqOf(app, member.session, roomId);
  await expectJson(await postMessage(app, member.session, roomId, "written-after-return", reopened), 201, RoomEvent);
  await expectJson(await postMessage(app, member.session, roomId, "written-without-the-reading"), 201, RoomEvent);
  expect(await postedTexts(app, admin.session, roomId)).toEqual([
    "written-after-return",
    "written-without-the-reading",
  ]);
});

// fails if: an `openedAtSeq` the client made up lets someone suspended write in the Room: the number only tells when
// a message was written, and access is still checked on every send (#365, ADR-0062; the 1st round of the review of #378)
it("a suspended member who sends any openedAtSeq gets 404, and nothing is stored", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { adaSession, admin, member, roomId, collectionId } = await scenario(app, deps);
  expect((await send(app, adaSession, "DELETE", `/collections/${collectionId}/grants/${member.userId}`)).status).toBe(
    204,
  );

  await expectJson(await postMessage(app, member.session, roomId, "forged-far-ahead", 999_999), 404, Problem);
  await expectJson(await postMessage(app, member.session, roomId, "forged-at-zero", 0), 404, Problem);
  await expectJson(await postMessage(app, member.session, roomId, "forged-without-reading"), 404, Problem);
  expect(await postedTexts(app, admin.session, roomId)).toEqual([]);
});

// fails if: the refusal of #365 reads anyone's suspension in the Room, or the author's in any Room: the admin, never
// suspended, or the member in a Room they were not suspended in, would lose a message written with access
it("only the author's own suspension in that Room refuses a message written in an opening read before it", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { adaSession, admin, member, roomId, collectionId } = await scenario(app, deps);
  const other = await expectJson(
    await send(app, admin.session, "POST", "/rooms", { name: "Ops" }),
    201,
    RoomCreatedResponse,
  );
  const joined = await send(app, admin.session, "POST", `/rooms/${other.id}/members`, {
    eventId: nextEventId(),
    userId: member.userId,
  });
  expect(joined.status).toBe(201);
  const openedByAdmin = await lastSeqOf(app, admin.session, roomId);
  const openedOther = await lastSeqOf(app, member.session, other.id);
  expect((await send(app, adaSession, "DELETE", `/collections/${collectionId}/grants/${member.userId}`)).status).toBe(
    204,
  );

  await expectJson(
    await postMessage(app, admin.session, roomId, "admin-never-suspended", openedByAdmin),
    201,
    RoomEvent,
  );
  await expectJson(await postMessage(app, member.session, other.id, "in-another-room", openedOther), 201, RoomEvent);
  expect(await postedTexts(app, admin.session, roomId)).toEqual(["admin-never-suspended"]);
  expect(await postedTexts(app, admin.session, other.id)).toEqual(["in-another-room"]);
});

// fails if: the caps of #383 are read before the refusal of #365, so a message written before its author's suspension
// is told it calls too many agents instead of being dropped, or it asks any agent for a run
it("a message written before the author's suspension that mentions four agents is refused as suspended_since_opened, and asks no run", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { adaSession, admin, member, roomId, collectionId } = await scenario(app, deps);
  const agents: string[] = [];
  for (let n = 1; n <= 4; n += 1) {
    const created = await send(app, adaSession, "POST", "/agents", {
      name: `Helper ${n}`,
      description: "",
      instructions: "Be brief.",
      model: "test-small",
    });
    const agentId = (await expectJson(created, 201, AgentResponse)).id;
    const added = await send(app, admin.session, "POST", `/rooms/${roomId}/agents`, {
      eventId: nextEventId(),
      agentId,
    });
    expect(added.status).toBe(201);
    agents.push(agentId);
  }
  const opened = await lastSeqOf(app, member.session, roomId);
  const grant = `/collections/${collectionId}/grants/${member.userId}`;
  expect((await send(app, adaSession, "DELETE", grant)).status).toBe(204);
  expect((await send(app, adaSession, "PUT", grant)).status).toBe(204);

  const refused = await expectJson(
    await send(app, member.session, "POST", `/rooms/${roomId}/messages`, {
      eventId: nextEventId(),
      text: agents.map((_, n) => `@A${n}`).join(" "),
      mentions: agents.map((id) => ({ type: "agent", id })),
      mentionSpans: agents.map((id, n) => ({ start: n * 4, end: n * 4 + 3, type: "agent", id })),
      openedAtSeq: opened,
    }),
    409,
    Problem,
  );

  expect(refused.code).toBe("suspended_since_opened");
  expect(await postedTexts(app, admin.session, roomId)).toEqual([]);
  expect(deps.runLauncher.launched).toEqual([]);
});
