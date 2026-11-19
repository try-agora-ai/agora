import {
  fromPublicId,
  MeResponse,
  RoomEvent,
  RoomListResponse,
  RoomResponse,
  WorkspaceResponse,
} from "@agora/contracts";
import { joinWorkspace, makeTestDeps, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #420: the reading of a Room says what the person may change in it, as the `policy` module decides.

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const olga = { subject: "google-olga", email: "olga@acme.test", name: "Olga" };
const zed = { subject: "google-zed", email: "zed@globex.test", name: "Zed" };

let counter = 0;
const nextEventId = () => {
  counter += 1;
  return `0199e5c2-7f3a-7b4c-8d61-${counter.toString().padStart(12, "0")}`;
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
  const rooms = await expectJson(await app.request("/rooms", { headers: session }), 200, RoomListResponse);
  return { session, workspaceId: workspace.id, roomId: rooms.rooms[0]?.id ?? "" };
}

async function personIn(app: App, deps: TestDeps, account: typeof ada, workspaceId: string, role: "owner" | "member") {
  const session = await signIn(deps, "google", account);
  await joinWorkspace(deps, session, fromPublicId("workspace", workspaceId) ?? "", role);
  const me = await expectJson(await app.request("/me", { headers: session }), 200, MeResponse);
  return { session, userId: me.user.id };
}

/** Ada's default Room in Acme: Bea is a member of it, Olga an Owner of Acme outside it, Zed owns Globex. */
async function scenario(app: App, deps: TestDeps) {
  const acme = await ownerOf(app, deps, ada, "Acme");
  const beaIn = await personIn(app, deps, bea, acme.workspaceId, "member");
  await expectJson(
    await send(app, acme.session, "POST", `/rooms/${acme.roomId}/members`, {
      eventId: nextEventId(),
      userId: beaIn.userId,
    }),
    201,
    RoomEvent,
  );
  return {
    ada: acme.session,
    bea: beaIn.session,
    olga: (await personIn(app, deps, olga, acme.workspaceId, "owner")).session,
    zed: (await ownerOf(app, deps, zed, "Globex")).session,
    roomId: acme.roomId,
  };
}

const flagsOf = async (app: App, session: Headers, roomId: string) => {
  const room = await expectJson(await app.request(`/rooms/${roomId}`, { headers: session }), 200, RoomResponse);
  return {
    canRename: room.canRename,
    canManageMembers: room.canManageMembers,
    canManageAgents: room.canManageAgents,
    // #758: no API sends it anymore; the contract still reads one from before.
    canManageCollections: room.canManageCollections,
  };
};
const all = (value: boolean) => ({
  canRename: value,
  canManageMembers: value,
  canManageAgents: value,
  canManageCollections: undefined,
});

// fails if: the reading does not tell an admin what they may change
it("an admin of the Room reads every flag true", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { ada, roomId } = await scenario(app, deps);

  expect(await flagsOf(app, ada, roomId)).toEqual(all(true));
});

// fails if: a member who is not an admin is offered the controls of an admin
it("a member who is not an admin reads every flag false", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { bea, roomId } = await scenario(app, deps);

  expect(await flagsOf(app, bea, roomId)).toEqual(all(false));
});

// fails if: being Owner of the workspace counts as being admin of the Room
it("an Owner who only reads the Room, and then joins it as a member, reads every flag false", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { olga, roomId } = await scenario(app, deps);

  expect(await flagsOf(app, olga, roomId)).toEqual(all(false));
  await expectJson(await send(app, olga, "POST", `/rooms/${roomId}/join`, { eventId: nextEventId() }), 201, RoomEvent);
  expect(await flagsOf(app, olga, roomId)).toEqual(all(false));
});

// fails if: an admin's flags follow the Room of another workspace, or reveal it exists
it("an admin of another workspace gets 404 for the Room, and their own Room keeps its flags", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { zed, roomId } = await scenario(app, deps);
  const globex = (await expectJson(await app.request("/rooms", { headers: zed }), 200, RoomListResponse)).rooms[0];

  expect((await app.request(`/rooms/${roomId}`, { headers: zed })).status).toBe(404);
  expect(await flagsOf(app, zed, globex?.id ?? "")).toEqual(all(true));
});
