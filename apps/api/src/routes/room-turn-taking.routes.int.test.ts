import {
  fromPublicId,
  MeResponse,
  Problem,
  RoomEvent,
  RoomListResponse,
  RoomResponse,
  RoomTurnTakingBody,
  WorkspaceResponse,
} from "@agora/contracts";
import { joinWorkspace, makeTestDeps, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #1328 (ADR-0117): an admin of the Room switches how its agents take a turn uncalled, through the route the web calls.

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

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

/** Ada's workspace and its default Room, with Bea in both as a member. */
async function scenario(app: App, deps: TestDeps) {
  const acme = await ownerOf(app, deps, ada, "Acme");
  const { rooms } = await expectJson(await app.request("/rooms", { headers: acme.session }), 200, RoomListResponse);
  const roomId = rooms[0]?.id ?? "";
  const beaSession = await signIn(deps, "google", bea);
  await joinWorkspace(deps, beaSession, fromPublicId("workspace", acme.workspaceId) ?? "", "member");
  const me = await expectJson(await app.request("/me", { headers: beaSession }), 200, MeResponse);
  const added = await send(app, acme.session, "POST", `/rooms/${roomId}/members`, {
    eventId: "0199e5c2-7f3a-7b4c-8d60-000000001328",
    userId: me.user.id,
  });
  await expectJson(added, 201, RoomEvent);
  return { acme, beaSession, roomId };
}

// fails if: the admin cannot switch the Room to "only when called", or the Room does not read back the switch
it("an admin switches the Room's agents to answer only when called, and the Room reads it back", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { acme, roomId } = await scenario(app, deps);

  const before = await expectJson(await app.request(`/rooms/${roomId}`, { headers: acme.session }), 200, RoomResponse);
  const switched = await send(app, acme.session, "PUT", `/rooms/${roomId}/turn-taking`, { turnTaking: "called_only" });

  expect(before).toMatchObject({ turnTaking: "natural", canChangeTurnTaking: true });
  expect(await expectJson(switched, 200, RoomTurnTakingBody)).toEqual({ turnTaking: "called_only" });
  const after = await expectJson(await app.request(`/rooms/${roomId}`, { headers: acme.session }), 200, RoomResponse);
  expect(after.turnTaking).toBe("called_only");
});

// fails if: a member who is not an admin switches it, or a person of another workspace learns the Room exists
it("refuses a member with 403 and a person of another workspace with 404", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { beaSession, roomId } = await scenario(app, deps);
  const globex = await ownerOf(app, deps, linus, "Globex");

  const byMember = await send(app, beaSession, "PUT", `/rooms/${roomId}/turn-taking`, { turnTaking: "called_only" });
  const byOutsider = await send(app, globex.session, "PUT", `/rooms/${roomId}/turn-taking`, {
    turnTaking: "called_only",
  });

  expect((await expectJson(byMember, 403, Problem)).code).toBe("forbidden");
  expect((await expectJson(byOutsider, 404, Problem)).code).toBe("not_found");
  const seen = await expectJson(await app.request(`/rooms/${roomId}`, { headers: beaSession }), 200, RoomResponse);
  expect(seen).toMatchObject({ turnTaking: "natural", canChangeTurnTaking: false });
});
