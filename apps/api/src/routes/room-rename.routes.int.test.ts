import {
  fromPublicId,
  MeResponse,
  Problem,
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

// Renaming a Room (#115, item 4), the default Room included, through the route the web calls.

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

let counter = 0;
const nextEventId = () => {
  counter += 1;
  return `0199e5c2-7f3a-7b4c-8d60-${counter.toString().padStart(12, "0")}`;
};

const send = (app: App, session: Headers, method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { ...Object.fromEntries(session), "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

async function ownerOf(app: App, deps: TestDeps, account: typeof ada, name: string) {
  const session = await signIn(deps, "google", account);
  const workspace = await expectJson(await send(app, session, "POST", "/workspaces", { name }), 201, WorkspaceResponse);
  return { session, workspaceId: workspace.id };
}

async function roomsOf(app: App, session: Headers) {
  return (await expectJson(await app.request("/rooms", { headers: session }), 200, RoomListResponse)).rooms;
}

/** Ada's workspace and its default Room, with Bea in both as a member. */
async function scenario(app: App, deps: TestDeps) {
  const acme = await ownerOf(app, deps, ada, "Acme");
  const [general] = await roomsOf(app, acme.session);
  const roomId = general?.id ?? "";
  const beaSession = await signIn(deps, "google", bea);
  await joinWorkspace(deps, beaSession, fromPublicId("workspace", acme.workspaceId) ?? "", "member");
  const me = await expectJson(await app.request("/me", { headers: beaSession }), 200, MeResponse);
  const added = await send(app, acme.session, "POST", `/rooms/${roomId}/members`, {
    eventId: nextEventId(),
    userId: me.user.id,
  });
  await expectJson(added, 201, RoomEvent);
  return { ada: acme.session, bea: beaSession, roomId };
}

/** The Room's name in its detail and in the list, and the names of its rename events, as `session` reads them. */
async function renamesSeenBy(app: App, session: Headers, roomId: string) {
  const room = await expectJson(await app.request(`/rooms/${roomId}`, { headers: session }), 200, RoomResponse);
  const log = await expectJson(
    await app.request(`/rooms/${roomId}/events`, { headers: session }),
    200,
    RoomEventsResponse,
  );
  return {
    name: room.name,
    listed: (await roomsOf(app, session)).find((listed) => listed.id === roomId)?.name,
    renames: log.events.flatMap((event) => (event.type === "room.renamed" ? [event.payload.name] : [])),
  };
}

// fails if: the route does not rename, or answers with something other than the stored event
it("an admin renames the default Room: 201 with the room.renamed event, and every member reads the new name", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada, bea, roomId } = await scenario(app, deps);
  const eventId = nextEventId();

  const res = await send(app, ada, "PATCH", `/rooms/${roomId}`, { eventId, name: "Acme team" });

  const event = await expectJson(res, 201, RoomEvent);
  expect({ type: event.type, eventId: event.eventId, payload: event.payload }).toEqual({
    type: "room.renamed",
    eventId,
    payload: { name: "Acme team" },
  });
  const expected = { name: "Acme team", listed: "Acme team", renames: ["Acme team"] };
  expect(await renamesSeenBy(app, ada, roomId)).toEqual(expected);
  expect(await renamesSeenBy(app, bea, roomId)).toEqual(expected);
  // A retry of the same request: 200 with the stored event, nothing new in the log.
  const again = await send(app, ada, "PATCH", `/rooms/${roomId}`, { eventId, name: "Acme team" });
  expect((await expectJson(again, 200, RoomEvent)).seq).toBe(event.seq);
});

// fails if: a member who is not an admin renames the Room
it("a member who is not an admin gets 403, and the name stays", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { bea, roomId } = await scenario(app, deps);

  const res = await send(app, bea, "PATCH", `/rooms/${roomId}`, { eventId: nextEventId(), name: "Bea's Room" });

  expect((await expectJson(res, 403, Problem)).code).toBe("forbidden");
  expect(await renamesSeenBy(app, bea, roomId)).toEqual({ name: "General", listed: "General", renames: [] });
});

// fails if: a person of another workspace renames the Room, or learns that it exists
it("a person of another workspace gets 404, like a Room that does not exist, and the name stays", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada, roomId } = await scenario(app, deps);
  const globex = await ownerOf(app, deps, linus, "Globex");

  const res = await send(app, globex.session, "PATCH", `/rooms/${roomId}`, { eventId: nextEventId(), name: "Mine" });

  expect((await expectJson(res, 404, Problem)).code).toBe("not_found");
  expect(await renamesSeenBy(app, ada, roomId)).toEqual({ name: "General", listed: "General", renames: [] });
});

// fails if: an empty name, the same name or a request without a session is accepted
it.each([
  { name: "an empty name", body: { name: "  " }, signedIn: true, status: 400, code: "validation_failed" },
  { name: "the name it has", body: { name: "General" }, signedIn: true, status: 409, code: "room_name_unchanged" },
  { name: "no session", body: { name: "Acme team" }, signedIn: false, status: 401, code: "unauthorized" },
])("renaming with $name answers $status $code", async ({ body, signedIn, status, code }) => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada, roomId } = await scenario(app, deps);

  const res = await send(app, signedIn ? ada : new Headers(), "PATCH", `/rooms/${roomId}`, {
    eventId: nextEventId(),
    ...body,
  });

  expect((await expectJson(res, status, Problem)).code).toBe(code);
  expect(await renamesSeenBy(app, ada, roomId)).toEqual({ name: "General", listed: "General", renames: [] });
});

// fails if: a resend answers before the permission check, handing a message of the Room to someone who left it
it("a person who left the Room gets 404 for a rename with the eventId of one of its messages, never the message", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada, bea, roomId } = await scenario(app, deps);
  const eventId = nextEventId();
  await expectJson(
    await send(app, bea, "POST", `/rooms/${roomId}/messages`, { eventId, text: "secret plan" }),
    201,
    RoomEvent,
  );
  const me = await expectJson(await app.request("/me", { headers: bea }), 200, MeResponse);
  const left = await send(app, bea, "DELETE", `/rooms/${roomId}/members/${me.user.id}`, { eventId: nextEventId() });
  await expectJson(left, 201, RoomEvent);

  const res = await send(app, bea, "PATCH", `/rooms/${roomId}`, { eventId, name: "Bea's Room" });

  expect((await expectJson(res, 404, Problem)).code).toBe("not_found");
  expect(await renamesSeenBy(app, ada, roomId)).toEqual({ name: "General", listed: "General", renames: [] });
});

// fails if: a rename with the eventId of a message answers with the message, or with something other than a 409
it("an admin who renames with the eventId of a member's message gets 409 event_id_conflict, without the message", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada, bea, roomId } = await scenario(app, deps);
  const eventId = nextEventId();
  await expectJson(
    await send(app, bea, "POST", `/rooms/${roomId}/messages`, { eventId, text: "secret plan" }),
    201,
    RoomEvent,
  );

  const res = await send(app, ada, "PATCH", `/rooms/${roomId}`, { eventId, name: "Acme team" });

  const body = await res.text();
  expect(body).not.toContain("secret plan");
  expect(res.status).toBe(409);
  expect(Problem.parse(JSON.parse(body)).code).toBe("event_id_conflict");
  expect(await renamesSeenBy(app, ada, roomId)).toEqual({ name: "General", listed: "General", renames: [] });
});
