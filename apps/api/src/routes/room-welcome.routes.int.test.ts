import {
  CreatedTeamResponse,
  MeResponse,
  Problem,
  RoomEvent,
  RoomListResponse,
  RoomResponse,
  RoomWelcomeBody,
  WorkspaceResponse,
} from "@agora/contracts";
import { makeTestDeps, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #1411 (ADR-0171): an admin of a team Room switches "Welcome new members", and a person added through the route the
// web calls is welcomed by the team's lead.

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;
type Account = { subject: string; email: string; name: string };

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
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

async function memberOf(app: App, deps: TestDeps, owner: Headers, account: Account) {
  await send(app, owner, "POST", "/invites", { email: account.email });
  const session = await signIn(deps, "google", account);
  const token = new URL(deps.mailer.lastLinkTo(account.email)).hash.replace(/^#token=/, "");
  await expectJson(await send(app, session, "POST", "/invites/accept", { token }), 200, WorkspaceResponse);
  const me = await expectJson(await app.request("/me", { headers: session }), 200, MeResponse);
  return { session, userId: me.user.id };
}

/** Ada's workspace with the Product team, on the test catalog's model, and its Room. */
async function productTeam(app: App, deps: TestDeps) {
  const owner = await ownerOf(app, deps, ada, "Acme");
  const models = await send(app, owner, "PUT", "/models", {
    disabledProviders: [],
    disabledModels: [],
    defaultModelId: "test-small",
  });
  expect(models.status).toBe(200);
  const team = await expectJson(
    await send(app, owner, "POST", "/team-templates/product/team"),
    201,
    CreatedTeamResponse,
  );
  return { owner, roomId: team.roomId ?? "" };
}

// fails if: a person added to a team Room by the route is not welcomed, or the switch does not stop the next welcome
it("a person added to a team Room is welcomed; after an admin turns the welcome off, the next one is not", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, roomId } = await productTeam(app, deps);
  const beaMember = await memberOf(app, deps, owner, bea);
  const linusMember = await memberOf(app, deps, owner, linus);

  const added = await send(app, owner, "POST", `/rooms/${roomId}/members`, {
    eventId: "0199e5c2-7f3a-7b4c-8d60-000000001411",
    userId: beaMember.userId,
  });
  await expectJson(added, 201, RoomEvent);
  const before = await expectJson(await app.request(`/rooms/${roomId}`, { headers: owner }), 200, RoomResponse);
  const off = await send(app, owner, "PUT", `/rooms/${roomId}/welcome`, { welcomeNewMembers: false });
  const after = await expectJson(await app.request(`/rooms/${roomId}`, { headers: owner }), 200, RoomResponse);
  await send(app, owner, "POST", `/rooms/${roomId}/members`, {
    eventId: "0199e5c2-7f3a-7b4c-8d60-000000001412",
    userId: linusMember.userId,
  });

  expect(before).toMatchObject({ welcomeNewMembers: true, canChangeWelcome: true });
  expect(await expectJson(off, 200, RoomWelcomeBody)).toEqual({ welcomeNewMembers: false });
  expect(after.welcomeNewMembers).toBe(false);
  // The creator's welcome, then Bea's; none for Linus.
  expect(deps.runLauncher.launched).toHaveLength(2);
});

// fails if: a member who is not an admin switches it, a Room of no team has a switch, or another workspace learns of it
it("refuses a member with 403, and a Room of no team or of another workspace with 404", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, roomId } = await productTeam(app, deps);
  const beaMember = await memberOf(app, deps, owner, bea);
  await send(app, owner, "POST", `/rooms/${roomId}/members`, {
    eventId: "0199e5c2-7f3a-7b4c-8d60-000000001413",
    userId: beaMember.userId,
  });
  const { rooms } = await expectJson(await app.request("/rooms", { headers: owner }), 200, RoomListResponse);
  const general = rooms.find((room) => room.id !== roomId)?.id ?? "";
  const globex = await ownerOf(app, deps, linus, "Globex");

  const byMember = await send(app, beaMember.session, "PUT", `/rooms/${roomId}/welcome`, { welcomeNewMembers: false });
  const noTeam = await send(app, owner, "PUT", `/rooms/${general}/welcome`, { welcomeNewMembers: false });
  const byOutsider = await send(app, globex, "PUT", `/rooms/${roomId}/welcome`, { welcomeNewMembers: false });

  expect((await expectJson(byMember, 403, Problem)).code).toBe("forbidden");
  expect((await expectJson(noTeam, 404, Problem)).code).toBe("not_found");
  expect((await expectJson(byOutsider, 404, Problem)).code).toBe("not_found");
  const room = await expectJson(await app.request(`/rooms/${roomId}`, { headers: owner }), 200, RoomResponse);
  expect(room.welcomeNewMembers).toBe(true);
});
