import { InviteSentResponse, Problem, RoomListResponse, RoomResponse, WorkspaceResponse } from "@agora/contracts";
import { makeTestDeps, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// The default Room of the workspace (#115), through the routes the web calls.

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;
type Account = { subject: string; email: string; name: string };

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const send = (app: App, session: Headers, method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { ...Object.fromEntries(session), "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

async function ownerOf(app: App, deps: TestDeps, account: Account, name: string) {
  const session = await signIn(deps, "google", account);
  await expectJson(await send(app, session, "POST", "/workspaces", { name }), 201, WorkspaceResponse);
  return session;
}

async function roomsOf(app: App, session: Headers) {
  return (await expectJson(await app.request("/rooms", { headers: session }), 200, RoomListResponse)).rooms;
}

async function membersOf(app: App, session: Headers, roomId: string) {
  const room = await expectJson(await app.request(`/rooms/${roomId}`, { headers: session }), 200, RoomResponse);
  return room.members.map((member) => `${member.name}:${member.role}`);
}

// fails if: the workspace the API creates comes without its default Room, or the Owner is not its admin
it("the Owner who creates a workspace finds its default Room in Work, as its admin", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");

  const rooms = await roomsOf(app, owner);

  expect(rooms.map((room) => room.name)).toEqual(["General"]);
  expect(await membersOf(app, owner, rooms[0]?.id ?? "")).toEqual(["Ada:admin"]);
});

// fails if: "Join workspace" leaves the person outside the default Room
it("a person who joins through an invite finds the default Room in Work, as a member", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  await expectJson(await send(app, owner, "POST", "/invites", { email: grace.email }), 201, InviteSentResponse);
  const session = await signIn(deps, "google", grace);
  const token = new URL(deps.mailer.lastLinkTo(grace.email)).hash.replace(/^#token=/, "");

  await expectJson(await send(app, session, "POST", "/invites/accept", { token }), 200, WorkspaceResponse);

  const [ownerRoom] = await roomsOf(app, owner);
  expect(await roomsOf(app, session)).toEqual([ownerRoom]);
  expect((await membersOf(app, session, ownerRoom?.id ?? "")).sort()).toEqual(["Ada:admin", "Grace:member"]);
});

// fails if: a person reaches the default Room of another workspace, or learns that it exists
it("the default Room of another workspace answers 404, like a Room that does not exist", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await ownerOf(app, deps, ada, "Acme");
  const globex = await ownerOf(app, deps, linus, "Globex");
  const [acmeRoom] = await roomsOf(app, acme);

  const res = await app.request(`/rooms/${acmeRoom?.id}`, { headers: globex });

  expect((await expectJson(res, 404, Problem)).code).toBe("not_found");
  expect((await roomsOf(app, globex)).map((room) => room.id)).not.toContain(acmeRoom?.id);
});
