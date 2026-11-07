import {
  AccessRequestResponse,
  AgentListResponse,
  AgentResponse,
  AgentRoomsResponse,
  CollectionResponse,
  fromPublicId,
  MeResponse,
  Problem,
  RealtimeMentioned,
  RoomAgentEntryResponse,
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

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const zed = { subject: "google-zed", email: "zed@globex.test", name: "Zed" };
const cal = { subject: "google-cal", email: "cal@acme.test", name: "Cal" };

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;

const json = (session: Headers) => ({ ...Object.fromEntries(session), "content-type": "application/json" });
let counter = 0;
const nextEventId = () => {
  counter += 1;
  return `0199e5c2-7f3a-7b4c-8d5e-${counter.toString().padStart(12, "0")}`;
};

async function userIdOf(app: App, session: Headers): Promise<string> {
  return (await expectJson(await app.request("/me", { headers: session }), 200, MeResponse)).user.id;
}

async function owner(app: App, deps: TestDeps, account: typeof ada, workspaceName: string) {
  const session = await signIn(deps, "google", account);
  const res = await app.request("/workspaces", {
    method: "POST",
    headers: json(session),
    body: JSON.stringify({ name: workspaceName }),
  });
  const workspace = await expectJson(res, 201, WorkspaceResponse);
  return { session, workspace, userId: await userIdOf(app, session) };
}

async function createAgent(app: App, session: Headers, name: string): Promise<string> {
  const res = await app.request("/agents", {
    method: "POST",
    headers: json(session),
    body: JSON.stringify({ name, description: "", instructions: "Be brief.", model: "test-small" }),
  });
  return (await expectJson(res, 201, AgentResponse)).id;
}

async function createRoom(app: App, session: Headers, name: string): Promise<string> {
  const res = await app.request("/rooms", { method: "POST", headers: json(session), body: JSON.stringify({ name }) });
  return (await expectJson(res, 201, RoomCreatedResponse)).id;
}

const addAgent = (app: App, session: Headers, roomId: string, agentId: string) =>
  app.request(`/rooms/${roomId}/agents`, {
    method: "POST",
    headers: json(session),
    body: JSON.stringify({ eventId: nextEventId(), agentId }),
  });
const removeAgent = (app: App, session: Headers, roomId: string, agentId: string) =>
  app.request(`/rooms/${roomId}/agents/${agentId}`, {
    method: "DELETE",
    headers: json(session),
    body: JSON.stringify({ eventId: nextEventId() }),
  });
const postMessage = (app: App, session: Headers, roomId: string, body: object) =>
  app.request(`/rooms/${roomId}/messages`, {
    method: "POST",
    headers: json(session),
    body: JSON.stringify({ eventId: nextEventId(), ...body }),
  });
const markRead = (app: App, session: Headers, roomId: string, seq: number) =>
  app.request(`/rooms/${roomId}/read`, { method: "POST", headers: json(session), body: JSON.stringify({ seq }) });
const listRooms = async (app: App, session: Headers) =>
  (await expectJson(await app.request("/rooms", { headers: session }), 200, RoomListResponse)).rooms;
const roomOf = async (app: App, session: Headers, roomId: string) =>
  expectJson(await app.request(`/rooms/${roomId}`, { headers: session }), 200, RoomResponse);
const eventsOf = async (app: App, session: Headers, roomId: string) =>
  (await expectJson(await app.request(`/rooms/${roomId}/events`, { headers: session }), 200, RoomEventsResponse))
    .events;

/** Ada's Room in Acme with Bea as an ordinary member, and Atlas in Acme's catalog; Zed owns Globex. */
async function scenario(app: App, deps: TestDeps) {
  const acme = await owner(app, deps, ada, "Acme");
  const roomId = await createRoom(app, acme.session, "Launch");
  const beaSession = await signIn(deps, "google", bea);
  await joinWorkspace(deps, beaSession, fromPublicId("workspace", acme.workspace.id) ?? "", "member");
  const beaId = await userIdOf(app, beaSession);
  const added = await app.request(`/rooms/${roomId}/members`, {
    method: "POST",
    headers: json(acme.session),
    body: JSON.stringify({ eventId: nextEventId(), userId: beaId }),
  });
  expect(added.status).toBe(201);
  const atlas = await createAgent(app, acme.session, "Atlas");
  return {
    ada: acme,
    bea: { session: beaSession, userId: beaId },
    zed: await owner(app, deps, zed, "Globex"),
    roomId,
    atlas,
  };
}

// fails if: adding an agent does not answer with agent.added, or the Room does not list the agent afterwards
it("an admin adds an agent: 201 with agent.added, and the Room lists it for every member", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada, bea, roomId, atlas } = await scenario(app, deps);

  const added = await expectJson(await addAgent(app, ada.session, roomId, atlas), 201, RoomEvent);

  expect(added).toMatchObject({ type: "agent.added", payload: { agentId: atlas, name: "Atlas" } });
  expect((await roomOf(app, bea.session, roomId)).agents).toEqual([{ agentId: atlas, name: "Atlas", archived: false }]);
  expect((await eventsOf(app, bea.session, roomId)).at(-1)).toEqual(added);
});

// fails if: an ordinary member adds or removes an agent through a direct call
it("an ordinary member gets 403 adding and removing an agent", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada, bea, roomId, atlas } = await scenario(app, deps);
  await addAgent(app, ada.session, roomId, atlas);
  const nova = await createAgent(app, ada.session, "Nova");

  expect((await expectJson(await addAgent(app, bea.session, roomId, nova), 403, Problem)).code).toBe("forbidden");
  expect((await expectJson(await removeAgent(app, bea.session, roomId, atlas), 403, Problem)).code).toBe("forbidden");
  expect((await roomOf(app, ada.session, roomId)).agents.map((agent) => agent.name)).toEqual(["Atlas"]);
});

// fails if: an archived agent or one of another workspace is added, or the answers reveal more than they should
it("an archived agent answers 409 agent_archived, an agent of another workspace 404, and Globex sees no Room", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada, zed, roomId } = await scenario(app, deps);
  const old = await createAgent(app, ada.session, "Old");
  await app.request(`/agents/${old}/archive`, { method: "POST", headers: json(ada.session) });
  const foreign = await createAgent(app, zed.session, "Foreign");

  expect((await expectJson(await addAgent(app, ada.session, roomId, old), 409, Problem)).code).toBe("agent_archived");
  expect((await expectJson(await addAgent(app, ada.session, roomId, foreign), 404, Problem)).code).toBe("not_found");
  expect((await expectJson(await addAgent(app, zed.session, roomId, foreign), 404, Problem)).code).toBe("not_found");
  expect((await roomOf(app, ada.session, roomId)).agents).toEqual([]);
});

// fails if: removing answers anything but agent.removed, or the Room keeps listing the agent
it("an admin removes an agent: 201 with agent.removed, and removing again answers 404", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada, roomId, atlas } = await scenario(app, deps);
  await addAgent(app, ada.session, roomId, atlas);

  const removed = await expectJson(await removeAgent(app, ada.session, roomId, atlas), 201, RoomEvent);
  expect(removed).toMatchObject({ type: "agent.removed", payload: { agentId: atlas, name: "Atlas" } });
  expect((await roomOf(app, ada.session, roomId)).agents).toEqual([]);
  expect((await expectJson(await removeAgent(app, ada.session, roomId, atlas), 404, Problem)).code).toBe("not_found");
});

// fails if: a mention of an agent outside the Room is stored, or the refusal does not say which mention it was
it("a message mentioning an agent outside the Room answers 409 naming the mention, and nothing is written", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada, roomId, atlas } = await scenario(app, deps);
  const before = await eventsOf(app, ada.session, roomId);

  const res = await postMessage(app, ada.session, roomId, {
    text: "@Atlas sum it up",
    mentions: [{ type: "agent", id: atlas }],
    mentionSpans: [{ start: 0, end: 6, type: "agent", id: atlas }],
  });

  expect(await expectJson(res, 409, Problem)).toMatchObject({
    code: "mention_not_available",
    mention: { type: "agent", id: atlas },
  });
  expect(await eventsOf(app, ada.session, roomId)).toEqual(before);
});

// fails if: the API stores a mention it was not given, or loses the ones it was given
it("a message with mentions is stored with them, and one with @Atlas only in the text has none", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada, bea, roomId, atlas } = await scenario(app, deps);
  await addAgent(app, ada.session, roomId, atlas);

  const plain = await expectJson(await postMessage(app, ada.session, roomId, { text: "@Atlas hi" }), 201, RoomEvent);
  const mentioning = await expectJson(
    await postMessage(app, ada.session, roomId, {
      text: "@Atlas ask @Bea",
      mentions: [
        { type: "agent", id: atlas },
        { type: "user", id: bea.userId },
      ],
      mentionSpans: [
        { start: 0, end: 6, type: "agent", id: atlas },
        { start: 11, end: 15, type: "user", id: bea.userId },
      ],
    }),
    201,
    RoomEvent,
  );

  expect(plain.payload).toEqual({ text: "@Atlas hi" });
  expect(mentioning.payload).toEqual({
    text: "@Atlas ask @Bea",
    mentions: [
      { type: "agent", id: atlas },
      { type: "user", id: bea.userId },
    ],
    mentionSpans: [
      { start: 0, end: 6, type: "agent", id: atlas },
      { start: 11, end: 15, type: "user", id: bea.userId },
    ],
  });
});

// fails if: a mention list that does not match its places in the text reaches the domain
it("mentions without their place in the text answer 400", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada, roomId, atlas } = await scenario(app, deps);
  await addAgent(app, ada.session, roomId, atlas);

  const res = await postMessage(app, ada.session, roomId, { text: "hi", mentions: [{ type: "agent", id: atlas }] });

  expect((await expectJson(res, 400, Problem)).code).toBe("validation_failed");
});

// fails if: the "@" mark shows for the wrong person, or opening the Room does not clear it
it("the list marks the Room for the person mentioned until they mark it read", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada, bea, roomId } = await scenario(app, deps);

  const posted = await expectJson(
    await postMessage(app, ada.session, roomId, {
      text: "@Bea look",
      mentions: [{ type: "user", id: bea.userId }],
      mentionSpans: [{ start: 0, end: 4, type: "user", id: bea.userId }],
    }),
    201,
    RoomEvent,
  );

  // Ada also has the workspace's default Room (#115), where nobody was mentioned.
  const marks = async (session: typeof bea.session) =>
    (await listRooms(app, session)).map((room) => [room.name, room.access === "member" && room.mentioned]).sort();
  expect(await marks(bea.session)).toEqual([["Launch", true]]);
  expect(await marks(ada.session)).toEqual([
    ["General", false],
    ["Launch", false],
  ]);
  expect((await markRead(app, bea.session, roomId, posted.seq)).status).toBe(204);
  expect(await marks(bea.session)).toEqual([["Launch", false]]);
});

// fails if: a person outside the Room marks it read or learns that it exists
it("marking read answers 404 to a person of another workspace", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { zed, roomId } = await scenario(app, deps);

  expect((await expectJson(await markRead(app, zed.session, roomId, 1), 404, Problem)).code).toBe("not_found");
});

// fails if: the archive confirmation reads Rooms the person cannot see, or another workspace reads the agent's Rooms
it("the Rooms of an agent name only those the person is in, and count the others", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada, bea, zed, roomId, atlas } = await scenario(app, deps);
  const board = await createRoom(app, ada.session, "Board");
  await addAgent(app, ada.session, roomId, atlas);
  await addAgent(app, ada.session, board, atlas);

  const seenByBea = await expectJson(
    await app.request(`/agents/${atlas}/rooms`, { headers: bea.session }),
    200,
    AgentRoomsResponse,
  );
  expect(seenByBea).toEqual({ rooms: [{ id: roomId, name: "Launch" }], otherRooms: 1 });
  const byZed = await app.request(`/agents/${atlas}/rooms`, { headers: zed.session });
  expect((await expectJson(byZed, 404, Problem)).code).toBe("not_found");
});

// fails if: the person mentioned learns of it only by reading the list again
it("the stream tells the person mentioned, in a Room it does not follow, as it happens", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada, bea, roomId } = await scenario(app, deps);
  const other = await createRoom(app, ada.session, "Other");
  await app.request(`/rooms/${other}/members`, {
    method: "POST",
    headers: json(ada.session),
    body: JSON.stringify({ eventId: nextEventId(), userId: bea.userId }),
  });

  const sse = openSse(await app.request(`/realtime?room=${other}`, { headers: bea.session }));
  const [ready] = await sse.events(1);
  expect(ready?.event).toBe("ready");
  await postMessage(app, ada.session, roomId, {
    text: "@Bea look",
    mentions: [{ type: "user", id: bea.userId }],
    mentionSpans: [{ start: 0, end: 4, type: "user", id: bea.userId }],
  });

  const [mentioned] = await sse.events(1);
  expect(mentioned?.event).toBe("room.mentioned");
  expect(RealtimeMentioned.parse(JSON.parse(mentioned?.data ?? ""))).toEqual({ roomId });
  await sse.close();
});

// #383 (P1 of epic #4): a message calls at most 3 agents, and an agent takes at most 5 requests waiting in the Room.

/** Ada's Room with `count` agents of hers in it. */
async function roomWithAgents(app: App, deps: TestDeps, count: number) {
  const ada_ = await owner(app, deps, ada, "Acme");
  const roomId = await createRoom(app, ada_.session, "Launch");
  const agents: string[] = [];
  for (let n = 1; n <= count; n += 1) {
    const agentId = await createAgent(app, ada_.session, `Helper ${n}`);
    expect((await addAgent(app, ada_.session, roomId, agentId)).status).toBe(201);
    agents.push(agentId);
  }
  return { session: ada_.session, roomId, agents };
}

/** A message mentioning each of `agents`, its places in the text included. */
const asking = (agents: string[]) => ({
  text: agents.map((_, n) => `@A${n}`).join(" "),
  mentions: agents.map((id) => ({ type: "agent", id })),
  mentionSpans: agents.map((id, n) => ({ start: n * 4, end: n * 4 + 3, type: "agent", id })),
});

// fails if: a message mentioning four agents is stored, or its refusal is not told by its own code
it("a message mentioning four agents answers 409 too_many_agents, and nothing is written", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, roomId, agents } = await roomWithAgents(app, deps, 4);
  const before = await eventsOf(app, session, roomId);

  const res = await postMessage(app, session, roomId, asking(agents));

  expect(await expectJson(res, 409, Problem)).toMatchObject({ code: "too_many_agents" });
  expect(await eventsOf(app, session, roomId)).toEqual(before);
});

// fails if: a sixth request waiting for an agent is stored, or the refusal does not name the agent
// fails if: the queue refusal omits the authoritative limit needed by a partially loaded Room.
it("with five requests waiting for an agent, a sixth answers 409 agent_queue_full naming it", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, roomId, agents } = await roomWithAgents(app, deps, 1);
  for (let n = 0; n < 5; n += 1) {
    await expectJson(await postMessage(app, session, roomId, asking(agents)), 201, RoomEvent);
  }
  const before = await eventsOf(app, session, roomId);

  const res = await postMessage(app, session, roomId, asking(agents));

  expect(await expectJson(res, 409, Problem)).toMatchObject({
    code: "agent_queue_full",
    queueLimit: 5,
    mention: { type: "agent", id: agents[0] },
  });
  expect(await eventsOf(app, session, roomId)).toEqual(before);
});

// #754 (ADR-0082): an agent brings the Collections it knows into the Room.

// fails if: an agent enters a Room whose member does not read what it brings, the refusal does not say who and what,
// the event does not say which agent brought a Collection, or a Collection an agent knows is removed from the Library
it("an agent whose Collection a member does not read answers 409 naming who and what; one that enters brings its Collections", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada, bea, roomId } = await scenario(app, deps);
  const collectionOf = async (name: string) =>
    (
      await expectJson(
        await app.request("/collections", {
          method: "POST",
          headers: json(ada.session),
          body: JSON.stringify({ name, items: [] }),
        }),
        201,
        CollectionResponse,
      )
    ).id;
  const sales = await collectionOf("Sales playbook");
  const pricing = await collectionOf("Pricing");
  const granted = await app.request(`/collections/${sales}/grants/${bea.userId}`, {
    method: "PUT",
    headers: json(ada.session),
  });
  expect(granted.status).toBe(204);
  const agentKnowing = async (name: string, collectionIds: string[]) => {
    const res = await app.request("/agents", {
      method: "POST",
      headers: json(ada.session),
      body: JSON.stringify({ name, description: "", instructions: "Be brief.", model: "test-small", collectionIds }),
    });
    return (await expectJson(res, 201, AgentResponse)).id;
  };
  const atlas = await agentKnowing("Navigator", [sales, pricing]);
  const scout = await agentKnowing("Scout", [sales]);

  const refused = await expectJson(await addAgent(app, ada.session, roomId, atlas), 409, Problem);
  const entered = await expectJson(await addAgent(app, ada.session, roomId, scout), 201, RoomEvent);
  // An admin's own link of the same Collection: its event names no agent.
  const linked = await app.request(`/rooms/${roomId}/collections`, {
    method: "POST",
    headers: json(ada.session),
    body: JSON.stringify({ eventId: nextEventId(), collectionId: sales }),
  });
  expect(linked.status).toBe(201);
  // An admin's unlink of what an agent keeps in the Room is refused, and the link stays.
  const unlink = await expectJson(
    await app.request(`/rooms/${roomId}/collections/${sales}`, {
      method: "DELETE",
      headers: json(ada.session),
      body: JSON.stringify({ eventId: nextEventId() }),
    }),
    409,
    Problem,
  );
  expect(unlink).toMatchObject({
    code: "collection_in_use",
    title: "An agent keeps this Collection",
    detail: "An agent of the Room brought this Collection. Take the agent out of the Room first.",
  });
  const removal = await expectJson(
    await app.request(`/collections/${sales}`, { method: "DELETE", headers: json(ada.session) }),
    409,
    Problem,
  );

  expect(refused).toMatchObject({
    code: "members_without_access",
    title: "Members without access",
    detail: "Members of the Room cannot read what this agent knows.",
    userIds: [bea.userId],
    collections: [{ collectionId: pricing, name: "Pricing" }],
  });
  expect(entered.type).toBe("agent.added");
  const brought = (await eventsOf(app, ada.session, roomId)).filter((event) => event.seq > entered.seq);
  expect(brought.map((event) => [event.type, "payload" in event ? event.payload : null])).toEqual([
    ["collection.added", { collectionId: sales, name: "Sales playbook", agentId: scout, permissionsVersion: 1 }],
    ["collection.added", { collectionId: sales, name: "Sales playbook", permissionsVersion: 2 }],
  ]);
  expect(removal).toMatchObject({
    code: "collection_in_use",
    detail: "It is linked to 1 Room and known by 2 agents. Take it out of them first.",
    roomCount: 1,
    agentCount: 2,
  });
});

// fails if: adding an agent tells an admin who does not read all it knows, and so does not see it (#945), that it
// exists or what it knows (ADR-0082, B1 of the review of #754)
it("an admin who does not read what the agent brings gets it as not found, without its Collections", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada, bea } = await scenario(app, deps);
  const collectionOf = async (name: string) =>
    (
      await expectJson(
        await app.request("/collections", {
          method: "POST",
          headers: json(ada.session),
          body: JSON.stringify({ name, items: [] }),
        }),
        201,
        CollectionResponse,
      )
    ).id;
  const sales = await collectionOf("Sales playbook");
  const pricing = await collectionOf("Pricing");
  const granted = await app.request(`/collections/${sales}/grants/${bea.userId}`, {
    method: "PUT",
    headers: json(ada.session),
  });
  expect(granted.status).toBe(204);
  const beasRoom = await createRoom(app, bea.session, "Deals");
  const agent = await app.request("/agents", {
    method: "POST",
    headers: json(ada.session),
    body: JSON.stringify({
      name: "Navigator",
      description: "",
      instructions: "Be brief.",
      model: "test-small",
      collectionIds: [sales, pricing],
    }),
  });
  const navigator = (await expectJson(agent, 201, AgentResponse)).id;

  const refused = await addAgent(app, bea.session, beasRoom, navigator);

  const text = await refused.clone().text();
  expect(text).not.toContain("Pricing");
  expect(text).not.toContain(pricing);
  expect((await expectJson(refused, 404, Problem)).code).toBe("not_found");
});

// #757 (ADR-0082): a change of an agent's knowledge suspends it in a Room whose member does not read it, and the
// Room's log says so with public ids.

// fails if: the suspension of an agent reaches the Room's log without who lacks what, or with bare ids
it("an edit of an agent's knowledge a member does not read suspends it in the Room, and the log says who and what", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada, bea, roomId } = await scenario(app, deps);
  const collectionOf = async (name: string) =>
    (
      await expectJson(
        await app.request("/collections", {
          method: "POST",
          headers: json(ada.session),
          body: JSON.stringify({ name, items: [] }),
        }),
        201,
        CollectionResponse,
      )
    ).id;
  const sales = await collectionOf("Sales playbook");
  const pricing = await collectionOf("Pricing");
  const granted = await app.request(`/collections/${sales}/grants/${bea.userId}`, {
    method: "PUT",
    headers: json(ada.session),
  });
  expect(granted.status).toBe(204);
  const body = (collectionIds: string[]) =>
    JSON.stringify({
      name: "Navigator",
      description: "",
      instructions: "Be brief.",
      model: "test-small",
      collectionIds,
    });
  const navigator = (
    await expectJson(
      await app.request("/agents", { method: "POST", headers: json(ada.session), body: body([sales]) }),
      201,
      AgentResponse,
    )
  ).id;
  await expectJson(await addAgent(app, ada.session, roomId, navigator), 201, RoomEvent);

  const edited = await app.request(`/agents/${navigator}`, {
    method: "PUT",
    headers: json(ada.session),
    body: body([pricing]),
  });
  const back = await app.request(`/agents/${navigator}`, {
    method: "PUT",
    headers: json(ada.session),
    body: body([sales]),
  });

  expect([edited.status, back.status]).toEqual([200, 200]);
  const events = (await eventsOf(app, ada.session, roomId)).filter(
    (event) => event.type === "agent.suspended" || event.type === "agent.reinstated",
  );
  expect(events.map((event) => [event.type, event.author, event.payload])).toEqual([
    [
      "agent.suspended",
      { type: "user", id: ada.userId },
      {
        agentId: navigator,
        name: "Navigator",
        collections: [{ collectionId: pricing, name: "Pricing" }],
        userIds: [bea.userId],
        hiddenCollectionCount: 0,
      },
    ],
    ["agent.reinstated", { type: "user", id: ada.userId }, { agentId: navigator, name: "Navigator" }],
  ]);
  // Bea does not read Pricing: the suspension counts it to her, by neither name nor id (ADR-0082, as #754's refusal).
  const read = await app.request(`/rooms/${roomId}/events?limit=100`, { headers: json(bea.session) });
  const text = await read.text();
  const toBea = RoomEventsResponse.parse(JSON.parse(text)).events.find((event) => event.type === "agent.suspended");
  expect(toBea && "payload" in toBea && toBea.payload).toEqual({
    agentId: navigator,
    name: "Navigator",
    collections: [],
    userIds: [bea.userId],
    hiddenCollectionCount: 1,
  });
  expect(text).not.toContain("Pricing");
  expect(text).not.toContain(pricing);
});

/** Bea and Cal in a Room with Navigator, which came to know Pricing and is suspended: neither reads it. */
async function navigatorWaiting(app: App, deps: TestDeps) {
  const { ada, bea, roomId } = await scenario(app, deps);
  const calSession = await signIn(deps, "google", cal);
  await joinWorkspace(deps, calSession, fromPublicId("workspace", ada.workspace.id) ?? "", "member");
  const calId = await userIdOf(app, calSession);
  const joined = await app.request(`/rooms/${roomId}/members`, {
    method: "POST",
    headers: json(ada.session),
    body: JSON.stringify({ eventId: nextEventId(), userId: calId }),
  });
  expect(joined.status).toBe(201);
  const created = await app.request("/collections", {
    method: "POST",
    headers: json(ada.session),
    body: JSON.stringify({ name: "Pricing", items: [] }),
  });
  const pricing = (await expectJson(created, 201, CollectionResponse)).id;
  const body = (collectionIds: string[]) =>
    JSON.stringify({
      name: "Navigator",
      description: "",
      instructions: "Be brief.",
      model: "test-small",
      collectionIds,
    });
  const made = await app.request("/agents", { method: "POST", headers: json(ada.session), body: body([]) });
  const navigator = (await expectJson(made, 201, AgentResponse)).id;
  await expectJson(await addAgent(app, ada.session, roomId, navigator), 201, RoomEvent);
  const edited = await app.request(`/agents/${navigator}`, {
    method: "PUT",
    headers: json(ada.session),
    body: body([pricing]),
  });
  expect(edited.status).toBe(200);
  const grant = async (userId: string) => {
    const granted = await app.request(`/collections/${pricing}/grants/${userId}`, {
      method: "PUT",
      headers: json(ada.session),
    });
    expect(granted.status).toBe(204);
  };
  return { session: ada.session, grant, roomId, beaId: bea.userId, calId };
}

const typesOf = async (app: App, session: Headers, roomId: string) =>
  (await eventsOf(app, session, roomId)).map((event) => event.type).filter((type) => type.startsWith("agent."));

const RETURNED = ["agent.added", "agent.suspended", "agent.reinstated"];

// fails if: the grant that was missing does not bring the agent back through the API
it("the grant a suspended agent lacked brings it back in the Room", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, grant, roomId, beaId, calId } = await navigatorWaiting(app, deps);

  await grant(beaId);
  await grant(calId);

  expect(await typesOf(app, session, roomId)).toEqual(RETURNED);
});

// fails if: the route of a member's departure does not hand in the return (the use case takes it as an argument)
it("removing from the Room the last member who did not read brings the agent back", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, grant, roomId, beaId, calId } = await navigatorWaiting(app, deps);
  await grant(beaId);

  const removed = await app.request(`/rooms/${roomId}/members/${calId}`, {
    method: "DELETE",
    headers: json(session),
    body: JSON.stringify({ eventId: nextEventId() }),
  });

  expect(removed.status).toBe(201);
  expect(await typesOf(app, session, roomId)).toEqual(RETURNED);
});

// fails if: the route that takes a person out of the workspace does not hand in the return
it("removing from the workspace the last member who did not read brings the agent back", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, grant, roomId, beaId, calId } = await navigatorWaiting(app, deps);
  await grant(beaId);

  const removed = await app.request(`/members/${calId}`, { method: "DELETE", headers: json(session) });

  expect(removed.status).toBe(204);
  expect(await typesOf(app, session, roomId)).toEqual(RETURNED);
});

// fails if: the Rooms of an agent leave out one where it is suspended, or do not mark it there alone (N4 of #757's
// review); or the log of a Room stops reading its page or its Owner's opening
it("the Rooms of an agent mark the one where it is suspended, and a Room's log still reads by page for an Owner", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada, bea, roomId } = await scenario(app, deps);
  const pricing = (
    await expectJson(
      await app.request("/collections", {
        method: "POST",
        headers: json(ada.session),
        body: JSON.stringify({ name: "Pricing", items: [] }),
      }),
      201,
      CollectionResponse,
    )
  ).id;
  const body = (collectionIds: string[]) =>
    JSON.stringify({
      name: "Navigator",
      description: "",
      instructions: "Be brief.",
      model: "test-small",
      collectionIds,
    });
  const navigator = (
    await expectJson(
      await app.request("/agents", { method: "POST", headers: json(ada.session), body: body([]) }),
      201,
      AgentResponse,
    )
  ).id;
  const quiet = await createRoom(app, ada.session, "Quiet");
  for (const room of [roomId, quiet])
    await expectJson(await addAgent(app, ada.session, room, navigator), 201, RoomEvent);
  // Bea, in Launch, does not read Pricing: Navigator is suspended there, not in Quiet.
  expect(
    (await app.request(`/agents/${navigator}`, { method: "PUT", headers: json(ada.session), body: body([pricing]) }))
      .status,
  ).toBe(200);
  // A Room of Bea's, where Ada, the Owner, is no member.
  const beas = await createRoom(app, bea.session, "Bea's notes");
  for (const text of ["One.", "Two."]) {
    const posted = await app.request(`/rooms/${beas}/messages`, {
      method: "POST",
      headers: json(bea.session),
      body: JSON.stringify({ eventId: crypto.randomUUID(), text }),
    });
    expect(posted.status).toBe(201);
  }

  const rooms = await expectJson(
    await app.request(`/agents/${navigator}/rooms`, { headers: ada.session }),
    200,
    AgentRoomsResponse,
  );
  const page = await expectJson(
    await app.request(`/rooms/${beas}/events?limit=1`, { headers: ada.session }),
    200,
    RoomEventsResponse,
  );

  expect(rooms).toEqual({
    rooms: [
      { id: roomId, name: "Launch", suspended: true },
      { id: quiet, name: "Quiet" },
    ],
    otherRooms: 0,
  });
  expect(page.events.length).toBe(1);
  expect(deps.logger.lines.some((line) => String(line.msg).includes("opened"))).toBe(true);
});

// fails if: a member lists or opens an agent whose knowledge they do not read, the admin is not told before adding it
// who in the Room cannot read what it knows, or a member who is not admin, or another workspace, learns of it (#945)
it("an agent knowing what a member does not read is hidden from them, and the admin previews who it would leave out", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada, bea, zed, roomId, atlas } = await scenario(app, deps);
  const created = await app.request("/collections", {
    method: "POST",
    headers: json(ada.session),
    body: JSON.stringify({ name: "People", items: [] }),
  });
  const people = (await expectJson(created, 201, CollectionResponse)).id;
  const res = await app.request("/agents", {
    method: "POST",
    headers: json(ada.session),
    body: JSON.stringify({
      name: "HR",
      description: "",
      instructions: "Be brief.",
      model: "test-small",
      collectionIds: [people],
    }),
  });
  const hr = (await expectJson(res, 201, AgentResponse)).id;
  const entry = (session: Headers, agentId: string) =>
    app.request(`/rooms/${roomId}/agents/${agentId}/entry`, { headers: session });

  const listed = await expectJson(await app.request("/agents", { headers: bea.session }), 200, AgentListResponse);
  const opened = await expectJson(await app.request(`/agents/${hr}`, { headers: bea.session }), 404, Problem);
  const warned = await expectJson(await entry(ada.session, hr), 200, RoomAgentEntryResponse);
  const clear = await expectJson(await entry(ada.session, atlas), 200, RoomAgentEntryResponse);

  expect(listed.agents.map((agent) => agent.name)).toEqual(["Atlas"]);
  expect(opened.code).toBe("not_found");
  expect(warned).toEqual({
    missingAccess: [
      { userId: bea.userId, name: "Bea", collections: [{ id: people, name: "People" }], hiddenCollectionCount: 0 },
    ],
  });
  expect(clear).toEqual({ missingAccess: [] });
  expect((await entry(bea.session, atlas)).status).toBe(403);
  expect((await entry(zed.session, hr)).status).toBe(404);
});

// fails if: the preview of an agent's entry answers someone who may not ask it with anything but the problem of a Room
// or an agent that does not exist, or of not being the Room's admin, in full (#945)
it("the preview of an agent's entry answers its refusals in full: not admin, Room or agent not found", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada, bea, zed, roomId, atlas } = await scenario(app, deps);
  const calSession = await signIn(deps, "google", cal);
  await joinWorkspace(deps, calSession, fromPublicId("workspace", ada.workspace.id) ?? "", "member");
  const created = await app.request("/collections", {
    method: "POST",
    headers: json(ada.session),
    body: JSON.stringify({ name: "People", items: [] }),
  });
  const people = (await expectJson(created, 201, CollectionResponse)).id;
  const res = await app.request("/agents", {
    method: "POST",
    headers: json(ada.session),
    body: JSON.stringify({
      name: "HR",
      description: "",
      instructions: "Be brief.",
      model: "test-small",
      collectionIds: [people],
    }),
  });
  const hr = (await expectJson(res, 201, AgentResponse)).id;
  const beasRoom = await createRoom(app, bea.session, "Deals");
  // The whole problem but its requestId, which differs on each answer (toEqual takes an undefined key as absent).
  const entry = async (session: Headers, room: string, agentId: string, status: number) => ({
    ...(await expectJson(
      await app.request(`/rooms/${room}/agents/${agentId}/entry`, { headers: session }),
      status,
      Problem,
    )),
    requestId: undefined,
  });
  const roomNotFound = { type: "about:blank", status: 404, code: "not_found", title: "Not found" };

  expect(await entry(bea.session, roomId, atlas, 403)).toEqual({
    type: "about:blank",
    status: 403,
    code: "forbidden",
    title: "Forbidden",
    detail: "Only admins of the Room can do this.",
  });
  expect(await entry(bea.session, beasRoom, hr, 404)).toEqual({
    type: "about:blank",
    status: 404,
    code: "not_found",
    title: "Not found",
    detail: "This agent is not in your workspace.",
  });
  expect(await entry(zed.session, roomId, hr, 404)).toEqual(roomNotFound);
  expect(await entry(calSession, roomId, atlas, 404)).toEqual(roomNotFound);
  expect(
    await expectJson(
      await app.request(`/rooms/${beasRoom}/agents/${atlas}/entry`, { headers: bea.session }),
      200,
      RoomAgentEntryResponse,
    ),
  ).toEqual({ missingAccess: [] });
});

// fails if: the admin cannot ask the Owners for the access of a member who keeps the agent out, the answer does not
// name the agent's Collections, a resend emails again, or a member who is not admin, another workspace, or an admin
// who does not see the agent gets anything but the problem (#959)
it("the admin asks the Owners for what a member lacks of an agent's knowledge; the others are refused", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada, bea, zed, roomId, atlas } = await scenario(app, deps);
  const created = await app.request("/collections", {
    method: "POST",
    headers: json(ada.session),
    body: JSON.stringify({ name: "People", items: [] }),
  });
  const people = (await expectJson(created, 201, CollectionResponse)).id;
  const res = await app.request("/agents", {
    method: "POST",
    headers: json(ada.session),
    body: JSON.stringify({
      name: "HR",
      description: "",
      instructions: "Be brief.",
      model: "test-small",
      collectionIds: [people],
    }),
  });
  const hr = (await expectJson(res, 201, AgentResponse)).id;
  const beasRoom = await createRoom(app, bea.session, "Deals");
  const ask = (session: Headers, room: string, body: object) =>
    app.request(`/rooms/${room}/access-requests`, {
      method: "POST",
      headers: json(session),
      body: JSON.stringify(body),
    });
  const body = { eventId: nextEventId(), userId: bea.userId, agentId: hr };

  const asked = await expectJson(await ask(ada.session, roomId, body), 201, AccessRequestResponse);
  const resent = await expectJson(await ask(ada.session, roomId, body), 200, AccessRequestResponse);
  const notAdmin = await expectJson(await ask(bea.session, roomId, { ...body, eventId: nextEventId() }), 403, Problem);
  const unseen = await expectJson(await ask(bea.session, beasRoom, { ...body, eventId: nextEventId() }), 404, Problem);
  const elsewhere = await expectJson(await ask(zed.session, roomId, { ...body, eventId: nextEventId() }), 404, Problem);
  // Without an agent, the request is for what the Room requires, which is nothing here.
  const forTheRoom = await expectJson(
    await ask(ada.session, roomId, { eventId: nextEventId(), userId: bea.userId }),
    409,
    Problem,
  );
  const knowsNothing = await expectJson(
    await ask(ada.session, roomId, { ...body, eventId: nextEventId(), agentId: atlas }),
    409,
    Problem,
  );

  expect(asked).toEqual({ collections: [{ collectionId: people, name: "People" }] });
  expect(resent).toEqual(asked);
  expect(deps.mailer.sent.map((email) => email.subject)).toEqual(["Ada asks you to give Bea access to what HR knows"]);
  expect(notAdmin.code).toBe("forbidden");
  expect([unseen.code, unseen.title, unseen.detail]).toEqual([
    "not_found",
    "Not found",
    "This agent is not in your workspace.",
  ]);
  expect(forTheRoom.code).toBe("nothing_to_request");
  expect([elsewhere.code, elsewhere.detail]).toEqual(["not_found", undefined]);
  expect(knowsNothing.code).toBe("nothing_to_request");
});
