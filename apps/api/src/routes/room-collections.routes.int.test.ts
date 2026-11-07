import {
  CollectionResponse,
  fromPublicId,
  LinkableCollectionListResponse,
  MeResponse,
  Problem,
  RealtimeRoomEvent,
  RoomCollectionListResponse,
  RoomCreatedResponse,
  RoomEvent,
  toPublicId,
  WorkspaceResponse,
} from "@agora/contracts";
import { connectedCollectionInRoom, joinWorkspace, makeTestDeps, roomWithAgent, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";
import { openSse } from "../testing/read-sse.ts";

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const cal = { subject: "google-cal", email: "cal@acme.test", name: "Cal" };
const zed = { subject: "google-zed", email: "zed@globex.test", name: "Zed" };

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

async function ownerOf(app: App, deps: TestDeps, account: typeof ada, name: string) {
  const session = await signIn(deps, "google", account);
  const workspace = await expectJson(await send(app, session, "POST", "/workspaces", { name }), 201, WorkspaceResponse);
  return { session, workspaceId: fromPublicId("workspace", workspace.id) ?? "" };
}

/**
 * Ada owns Acme and the Collection Sales playbook, with a grant to Bea and to Cal; Bea is the admin of Launch, and Cal
 * an ordinary member of it. Since #301 a Collection is linked only when every active member of the Room reads it.
 */
async function scenario(app: App, deps: TestDeps) {
  const owner = await ownerOf(app, deps, ada, "Acme");
  const memberOfAcme = async (account: typeof ada) => {
    const session = await signIn(deps, "google", account);
    await joinWorkspace(deps, session, owner.workspaceId, "member");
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
    await send(app, owner.session, "POST", "/collections", { name: "Sales playbook", items: [] }),
    201,
    CollectionResponse,
  );
  for (const person of [admin, member]) {
    const granted = await send(app, owner.session, "PUT", `/collections/${collection.id}/grants/${person.userId}`);
    expect(granted.status).toBe(204);
  }
  return { owner, admin, member, roomId: room.id, collectionId: collection.id };
}

const link = (app: App, session: Headers, roomId: string, collectionId: string, eventId = nextEventId()) =>
  send(app, session, "POST", `/rooms/${roomId}/collections`, { eventId, collectionId });
const unlink = (app: App, session: Headers, roomId: string, collectionId: string) =>
  send(app, session, "DELETE", `/rooms/${roomId}/collections/${collectionId}`, { eventId: nextEventId() });

// fails if: the link does not answer the event, a member following the Room does not receive it, or the Room does not
// list the Collection
it("an admin with a grant links a Collection: 201 with the event, the members receive it live, the Room lists it", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { admin, member, roomId, collectionId } = await scenario(app, deps);
  const sse = openSse(await app.request(`/realtime?room=${roomId}`, { headers: member.session }));
  expect((await sse.events(1))[0]?.event).toBe("ready");

  const event = await expectJson(await link(app, admin.session, roomId, collectionId), 201, RoomEvent);
  expect({ type: event.type, payload: event.payload }).toEqual({
    type: "collection.added",
    payload: { collectionId, name: "Sales playbook", permissionsVersion: 1 },
  });

  const [frame] = await sse.events(1);
  const delivered = RealtimeRoomEvent.parse(JSON.parse(frame?.data ?? ""));
  expect({ roomId: delivered.roomId, type: delivered.event.type, seq: delivered.event.seq }).toEqual({
    roomId,
    type: "collection.added",
    seq: event.seq,
  });
  await sse.close();
  const listed = await expectJson(
    await app.request(`/rooms/${roomId}/collections`, { headers: member.session }),
    200,
    RoomCollectionListResponse,
  );
  expect(listed.collections.map(({ id, name, linkedBy }) => ({ id, name, linkedBy }))).toEqual([
    { id: collectionId, name: "Sales playbook", linkedBy: admin.userId },
  ]);
});

// fails if: resending the eventId of the link does not answer 200 with the same event, or a member who is not an
// admin, or an admin without a grant, is not refused
it("a resend answers 200 with the same event; a member gets 403 and an admin without a grant 404", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, admin, member, roomId, collectionId } = await scenario(app, deps);
  const eventId = nextEventId();

  const first = await expectJson(await link(app, admin.session, roomId, collectionId, eventId), 201, RoomEvent);
  const again = await expectJson(await link(app, admin.session, roomId, collectionId, eventId), 200, RoomEvent);
  expect(again.seq).toBe(first.seq);
  expect((await expectJson(await link(app, admin.session, roomId, collectionId), 409, Problem)).code).toBe(
    "already_a_member",
  );

  const other = await expectJson(
    await send(app, owner.session, "POST", "/collections", { name: "Pricing", items: [] }),
    201,
    CollectionResponse,
  );
  expect((await expectJson(await link(app, member.session, roomId, collectionId), 403, Problem)).code).toBe(
    "forbidden",
  );
  expect((await expectJson(await link(app, admin.session, roomId, other.id), 404, Problem)).code).toBe("not_found");
  expect((await expectJson(await unlink(app, member.session, roomId, collectionId), 403, Problem)).code).toBe(
    "forbidden",
  );
});

// fails if: removing a linked Collection is not answered 409 collection_in_use with the number of Rooms, or it stays
// refused once unlinked, or unlinking writes no collection.removed
it("removing a linked Collection answers 409 collection_in_use with roomCount; once unlinked it answers 204", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, admin, member, roomId, collectionId } = await scenario(app, deps);
  expect((await link(app, admin.session, roomId, collectionId)).status).toBe(201);

  const refused = await expectJson(
    await send(app, owner.session, "DELETE", `/collections/${collectionId}`),
    409,
    Problem,
  );
  expect({ code: refused.code, roomCount: refused.roomCount }).toEqual({ code: "collection_in_use", roomCount: 1 });

  const removed = await expectJson(await unlink(app, admin.session, roomId, collectionId), 201, RoomEvent);
  expect(removed.type).toBe("collection.removed");
  const listed = await expectJson(
    await app.request(`/rooms/${roomId}/collections`, { headers: member.session }),
    200,
    RoomCollectionListResponse,
  );
  expect(listed.collections).toEqual([]);
  expect((await send(app, owner.session, "DELETE", `/collections/${collectionId}`)).status).toBe(204);
});

// fails if: a person who does not read the Room, or one of another workspace, gets its Collections or what it may link
it("whoever does not read the Room gets 404 on its Collections, in the workspace and from another one", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, admin, member, roomId, collectionId } = await scenario(app, deps);
  expect((await link(app, admin.session, roomId, collectionId)).status).toBe(201);
  const dan = await signIn(deps, "google", { subject: "google-dan", email: "dan@acme.test", name: "Dan" });
  await joinWorkspace(deps, dan, owner.workspaceId, "member");
  const outsider = await ownerOf(app, deps, zed, "Globex");

  for (const session of [dan, outsider.session]) {
    for (const path of [`/rooms/${roomId}/collections`, `/rooms/${roomId}/collections/linkable`]) {
      expect((await expectJson(await app.request(path, { headers: session }), 404, Problem)).code).toBe("not_found");
    }
    expect((await expectJson(await link(app, session, roomId, collectionId), 404, Problem)).code).toBe("not_found");
  }
  expect(
    (
      await expectJson(
        await app.request(`/rooms/${roomId}/collections/linkable`, { headers: member.session }),
        403,
        Problem,
      )
    ).code,
  ).toBe("forbidden");
});

// fails if: the admin is not offered a Collection they may link, or is offered one the Room already uses
it("an admin is offered the Collections they may link that the Room does not use yet", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, admin, roomId, collectionId } = await scenario(app, deps);
  const pricing = await expectJson(
    await send(app, owner.session, "POST", "/collections", { name: "Pricing", items: [] }),
    201,
    CollectionResponse,
  );
  expect((await send(app, owner.session, "PUT", `/collections/${pricing.id}/grants/${admin.userId}`)).status).toBe(204);
  expect((await link(app, admin.session, roomId, collectionId)).status).toBe(201);

  const offered = await expectJson(
    await app.request(`/rooms/${roomId}/collections/linkable`, { headers: admin.session }),
    200,
    LinkableCollectionListResponse,
  );
  expect(offered.collections).toEqual([
    { id: expect.stringMatching(/^collection_/), name: "Company", connectionKinds: [], itemCount: 0 },
    { id: pricing.id, name: "Pricing", connectionKinds: [], itemCount: 0 },
  ]);
});

// fails if: the panel or the dialog of the Room's Collections does not say where the items come from, or the dialog
// how many it has (#285)
it("the Room's Collections and the ones to add say the kinds of Connection of their items", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, roomId } = await roomWithAgent(deps, ada);
  const { drive } = await connectedCollectionInRoom(deps, owner, roomId);
  const session = await signIn(deps, "google", ada);
  const room = toPublicId("room", roomId);
  await expectJson(
    await send(app, session, "POST", "/collections", {
      name: "Sales playbook",
      items: [{ dataSourceId: toPublicId("dataSource", drive) }],
    }),
    201,
    CollectionResponse,
  );

  const linked = await expectJson(
    await app.request(`/rooms/${room}/collections`, { headers: session }),
    200,
    RoomCollectionListResponse,
  );
  const offered = await expectJson(
    await app.request(`/rooms/${room}/collections/linkable`, { headers: session }),
    200,
    LinkableCollectionListResponse,
  );

  expect(linked.collections.map(({ name, connectionKinds }) => ({ name, connectionKinds }))).toEqual([
    { name: "Product docs", connectionKinds: ["notion", "google_drive", "files"] },
  ]);
  expect(
    offered.collections.map(({ name, connectionKinds, itemCount }) => ({ name, connectionKinds, itemCount })),
  ).toEqual([
    { name: "Company", connectionKinds: [], itemCount: 0 },
    { name: "Sales playbook", connectionKinds: ["google_drive"], itemCount: 1 },
  ]);
});

// fails if: a link that would leave an active member without access is not answered 409 members_without_access with
// who lacks it (by public id), the answer does not follow the contract, it still writes the link, or a person of
// another workspace learns about the Room from it instead of a 404
it("a link with an active member without access answers 409 members_without_access with the member; outsiders get 404", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, admin, member, roomId, collectionId } = await scenario(app, deps);
  const dan = await signIn(deps, "google", { subject: "google-dan", email: "dan@acme.test", name: "Dan" });
  await joinWorkspace(deps, dan, owner.workspaceId, "member");
  const danId = await userIdOf(app, dan);
  const added = await send(app, admin.session, "POST", `/rooms/${roomId}/members`, {
    eventId: nextEventId(),
    userId: danId,
  });
  expect(added.status).toBe(201);
  const outsider = await ownerOf(app, deps, zed, "Globex");

  const refused = await expectJson(await link(app, admin.session, roomId, collectionId), 409, Problem);
  expect({ code: refused.code, userIds: refused.userIds }).toEqual({
    code: "members_without_access",
    userIds: [danId],
  });
  expect((await expectJson(await link(app, outsider.session, roomId, collectionId), 404, Problem)).code).toBe(
    "not_found",
  );
  const listed = await expectJson(
    await app.request(`/rooms/${roomId}/collections`, { headers: member.session }),
    200,
    RoomCollectionListResponse,
  );
  expect(listed.collections).toEqual([]);
});
