import {
  DirectMessageListResponse,
  DirectMessagePeopleResponse,
  DirectMessageSummary,
  Problem,
  RoomEvent,
  RoomEventsResponse,
  RoomListResponse,
} from "@agora/contracts";
import { makeTestDeps, ownerOfNewWorkspace, type Person, personIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// ADR-0135: a direct message is a Room of kind `direct` that only its two people read. Everyone else, an Owner and a
// Manager of the workspace included, gets 404 on every route of it, as for a Room that does not exist.

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const cid = { subject: "google-cid", email: "cid@acme.test", name: "Cid" };
const mia = { subject: "google-mia", email: "mia@acme.test", name: "Mia" };
const dan = { subject: "google-dan", email: "dan@acme.test", name: "Dan" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

let counter = 0;
const nextEventId = () => {
  counter += 1;
  return `0199e5c2-7f3a-7b4c-8d62-${counter.toString().padStart(12, "0")}`;
};

const send = (app: App, person: Person, method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { ...Object.fromEntries(person.headers), "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const get = (app: App, person: Person, path: string) => app.request(path, { headers: person.headers });

const userIdOf = (person: Person) => `user_${person.auth.userId}`;

/** Ada owns Acme; Bea and Cid are members of it, Mia its Manager; Linus owns Globex. */
async function scenario(deps: TestDeps) {
  const owner = await ownerOfNewWorkspace(deps, ada);
  const workspaceId = owner.auth.workspaceId;
  return {
    owner,
    bea: await personIn(deps, workspaceId, bea, "member"),
    cid: await personIn(deps, workspaceId, cid, "member"),
    manager: await personIn(deps, workspaceId, mia, "manager"),
    outsider: await ownerOfNewWorkspace(deps, linus, "Globex"),
  };
}

async function open(app: App, from: Person, to: Person, status: 200 | 201) {
  return expectJson(
    await send(app, from, "POST", "/direct-messages", { userId: userIdOf(to) }),
    status,
    DirectMessageSummary,
  );
}

async function list(app: App, person: Person) {
  return (await expectJson(await get(app, person, "/direct-messages"), 200, DirectMessageListResponse)).directMessages;
}

// fails if: anyone but its two people, an Owner or a Manager of the workspace or a person of another workspace,
// reaches a direct message by a route of the Room, or sees it among the Rooms, in All rooms or in the Access log
it("a third person, the Owner, a Manager and another workspace get 404 on every route of a direct message", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, bea, cid, manager, outsider } = await scenario(deps);
  const { id } = await open(app, bea, cid, 201);
  const posted = await send(app, bea, "POST", `/rooms/${id}/messages`, { eventId: nextEventId(), text: "just us" });
  expect((await expectJson(posted, 201, RoomEvent)).seq).toBe(1);

  for (const other of [owner, manager, outsider, await personIn(deps, owner.auth.workspaceId, dan, "member")]) {
    const answers = [
      await get(app, other, `/rooms/${id}`),
      await get(app, other, `/rooms/${id}/events`),
      await get(app, other, `/realtime?room=${id}`),
      await send(app, other, "POST", `/rooms/${id}/messages`, { eventId: nextEventId(), text: "hi" }),
      await send(app, other, "POST", `/rooms/${id}/read`, { seq: 1 }),
      await send(app, other, "POST", `/rooms/${id}/join`, { eventId: nextEventId() }),
    ];
    for (const answer of answers) expect((await expectJson(answer, 404, Problem)).code).toBe("not_found");
    expect(await list(app, other)).toEqual([]);
    const rooms = await expectJson(await get(app, other, "/rooms"), 200, RoomListResponse);
    expect(rooms.rooms.map((room) => room.id)).not.toContain(id);
  }
  const all = await get(app, owner, "/rooms/all");
  expect(all.status).toBe(200);
  expect(await all.text()).not.toContain(id);
  const accessLog = await get(app, owner, "/rooms/access-log");
  expect(accessLog.status).toBe(200);
  expect(await accessLog.text()).not.toContain(id);
  for (const [person, path] of [
    [owner, "/runs"],
    [owner, "/rooms/search?q=just"],
    [manager, "/rooms/search?q=just"],
  ] as const) {
    const answer = await get(app, person, path);
    expect(answer.status).toBe(200);
    expect(await answer.text()).not.toContain(id);
  }

  const events = await expectJson(await get(app, cid, `/rooms/${id}/events`), 200, RoomEventsResponse);
  expect(events.events.map((event) => [event.seq, event.type])).toEqual([[1, "message.posted"]]);
  // ADR-0014: the content of a message never reaches the log.
  expect(JSON.stringify(deps.logger.lines)).not.toContain("just us");
});

// fails if: the Manager seat is not where it is said to be, so the 404 above would prove nothing about a Manager
it("the scenario's Manager is a Manager of the workspace", async () => {
  const deps = makeTestDeps();
  const { manager } = await scenario(deps);
  expect(manager.auth.role).toBe("manager");
});

// fails if: one of its two people adds a person or an agent to a direct message, renames or archives it, or learns it
// takes no such change by an answer other than the one a Room that does not exist gives
it("adding a member or an agent, renaming and archiving a direct message answer 404 to its own people", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { bea, cid, manager } = await scenario(deps);
  const { id } = await open(app, bea, cid, 201);

  for (const person of [bea, cid]) {
    const answers = [
      await send(app, person, "POST", `/rooms/${id}/members`, { eventId: nextEventId(), userId: userIdOf(manager) }),
      await send(app, person, "POST", `/rooms/${id}/agents`, {
        eventId: nextEventId(),
        agentId: "agent_0199e5c2-7f3a-7b4c-8d61-000000000001",
      }),
      await send(app, person, "PATCH", `/rooms/${id}`, { eventId: nextEventId(), name: "Ours" }),
      await send(app, person, "POST", `/rooms/${id}/archive`, { eventId: nextEventId() }),
    ];
    for (const answer of answers) expect((await expectJson(answer, 404, Problem)).code).toBe("not_found");
  }
  const events = await expectJson(await get(app, bea, `/rooms/${id}/events`), 200, RoomEventsResponse);
  expect(events.events).toEqual([]);
});

// fails if: opening twice, or from the other side, makes a second direct message, or two openings at once make two
it("opening a direct message again, from either side or twice at once, finds the same one", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, bea, cid } = await scenario(deps);

  const created = await open(app, bea, cid, 201);
  expect(created).toMatchObject({ with: { id: userIdOf(cid), name: "Cid" }, unread: 0 });
  expect((await open(app, bea, cid, 200)).id).toBe(created.id);
  const fromCid = await open(app, cid, bea, 200);
  expect(fromCid).toMatchObject({ id: created.id, with: { id: userIdOf(bea), name: "Bea" } });

  const both = await Promise.all([
    send(app, owner, "POST", "/direct-messages", { userId: userIdOf(bea) }),
    send(app, bea, "POST", "/direct-messages", { userId: userIdOf(owner) }),
  ]);
  const opened = await Promise.all(
    both.map(async (answer) => {
      expect([200, 201]).toContain(answer.status);
      return DirectMessageSummary.parse(await answer.json());
    }),
  );
  expect(both.map((answer) => answer.status).sort()).toEqual([200, 201]);
  expect(opened[0]?.id).toBe(opened[1]?.id);
  expect(opened[0]?.id).not.toBe(created.id);
});

// fails if: a person opens a direct message with themself, with a person of another workspace, with one removed from
// the workspace, or with one who does not exist, or learns which of those it was
it("a direct message with oneself is refused, and with a person outside the workspace answers 404", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, bea, cid, outsider } = await scenario(deps);

  const self = await send(app, bea, "POST", "/direct-messages", { userId: userIdOf(bea) });
  expect((await expectJson(self, 400, Problem)).code).toBe("cannot_message_yourself");
  const across = await send(app, bea, "POST", "/direct-messages", { userId: userIdOf(outsider) });
  expect((await expectJson(across, 404, Problem)).code).toBe("not_found");
  const back = await send(app, outsider, "POST", "/direct-messages", { userId: userIdOf(bea) });
  expect((await expectJson(back, 404, Problem)).code).toBe("not_found");
  const nobody = await send(app, bea, "POST", "/direct-messages", {
    userId: "user_0199e5c2-7f3a-7b4c-8d61-000000000009",
  });
  expect((await expectJson(nobody, 404, Problem)).code).toBe("not_found");

  expect((await send(app, owner, "DELETE", `/members/${userIdOf(cid)}`)).status).toBe(204);
  const removed = await send(app, bea, "POST", "/direct-messages", { userId: userIdOf(cid) });
  expect((await expectJson(removed, 404, Problem)).code).toBe("not_found");
  expect(await list(app, bea)).toEqual([]);
  expect(await list(app, outsider)).toEqual([]);
});

// fails if: the other person sees an empty direct message before its first message, or the unread count includes the
// person's own messages or ignores where they read up to
it("the list shows the other's direct message from its first message, with what is unread", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { bea, cid } = await scenario(deps);
  const { id } = await open(app, bea, cid, 201);

  expect(await list(app, cid)).toEqual([]);
  expect(await list(app, bea)).toEqual([
    expect.objectContaining({ id, unread: 0, with: expect.objectContaining({ name: "Cid" }) }),
  ]);

  for (const text of ["one", "two"])
    expect((await send(app, bea, "POST", `/rooms/${id}/messages`, { eventId: nextEventId(), text })).status).toBe(201);
  expect(await list(app, cid)).toEqual([
    expect.objectContaining({ id, unread: 2, with: expect.objectContaining({ name: "Bea" }) }),
  ]);
  expect(await list(app, bea)).toEqual([expect.objectContaining({ id, unread: 0 })]);

  expect((await send(app, cid, "POST", `/rooms/${id}/read`, { seq: 1 })).status).toBe(204);
  expect(await list(app, cid)).toEqual([expect.objectContaining({ id, unread: 1 })]);
  expect(
    (await send(app, cid, "POST", `/rooms/${id}/messages`, { eventId: nextEventId(), text: "three" })).status,
  ).toBe(201);
  expect(await list(app, bea)).toEqual([expect.objectContaining({ id, unread: 1 })]);
});

// fails if: the people to message include the caller, a person of another workspace or a removed one, or show more than
// the id and the name
it("the people to message are the other active people of the workspace, by name", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, bea, cid, outsider } = await scenario(deps);
  expect((await send(app, owner, "DELETE", `/members/${userIdOf(cid)}`)).status).toBe(204);

  const seen = await expectJson(await get(app, bea, "/direct-messages/people"), 200, DirectMessagePeopleResponse);
  expect(seen.people).toEqual([
    { id: userIdOf(owner), name: "Ada" },
    { id: expect.stringMatching(/^user_/), name: "Mia" },
  ]);
  const theirs = await expectJson(
    await get(app, outsider, "/direct-messages/people"),
    200,
    DirectMessagePeopleResponse,
  );
  expect(theirs.people).toEqual([]);
});

// fails if: one of its two people cannot read a direct message the list leaves out (the other's, still empty), or
// anyone else, an Owner included, learns it exists, or a Room answers as a direct message
it("each of its two people reads a direct message by its id, and everyone else gets 404", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, bea, cid, outsider } = await scenario(deps);
  const { id } = await open(app, bea, cid, 201);

  expect(await list(app, cid)).toEqual([]);
  const read = await expectJson(await get(app, cid, `/direct-messages/${id}`), 200, DirectMessageSummary);
  expect(read).toMatchObject({ id, with: { id: userIdOf(bea), name: "Bea" }, unread: 0 });
  for (const other of [owner, outsider])
    expect((await expectJson(await get(app, other, `/direct-messages/${id}`), 404, Problem)).code).toBe("not_found");
  const general = await expectJson(await get(app, owner, "/rooms"), 200, RoomListResponse);
  const room = general.rooms[0]?.id ?? "";
  expect((await expectJson(await get(app, owner, `/direct-messages/${room}`), 404, Problem)).code).toBe("not_found");
});
