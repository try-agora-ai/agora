import {
  fromPublicId,
  MeResponse,
  MessageSearchResponse,
  Problem,
  PushSettingsResponse,
  RoomCreatedResponse,
  WaitingOnYouResponse,
  WorkspaceResponse,
} from "@agora/contracts";
import { joinRoom, joinWorkspace, makeTestDeps, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// ADR-0124, ADR-0125, ADR-0126: GET /search/messages, GET /waiting and the browser notifications' routes, each
// limited to the person's workspace and to the Rooms they read.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const zed = { subject: "google-zed", email: "zed@globex.test", name: "Zed" };

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;

const json = (session: Headers) => ({ ...Object.fromEntries(session), "content-type": "application/json" });
let counter = 0;
const nextEventId = () => {
  counter += 1;
  return `0199e5c2-7f3a-7b4c-8d5e-${counter.toString().padStart(12, "0")}`;
};

async function owner(app: App, deps: TestDeps, account: typeof ada, workspaceName: string) {
  const session = await signIn(deps, "google", account);
  const res = await app.request("/workspaces", {
    method: "POST",
    headers: json(session),
    body: JSON.stringify({ name: workspaceName }),
  });
  const workspace = await expectJson(res, 201, WorkspaceResponse);
  return { session, workspace };
}

async function createRoom(app: App, session: Headers, name: string) {
  const res = await app.request("/rooms", { method: "POST", headers: json(session), body: JSON.stringify({ name }) });
  return (await expectJson(res, 201, RoomCreatedResponse)).id;
}

async function post(app: App, session: Headers, roomId: string, text: string, mention?: string) {
  const res = await app.request(`/rooms/${roomId}/messages`, {
    method: "POST",
    headers: json(session),
    body: JSON.stringify({
      eventId: nextEventId(),
      text,
      ...(mention && {
        mentions: [{ type: "user", id: mention }],
        mentionSpans: [{ type: "user", id: mention, start: 0, end: text.indexOf(" ") }],
      }),
    }),
  });
  expect(res.status).toBe(201);
}

const userIdOf = async (app: App, session: Headers) =>
  (await expectJson(await app.request("/me", { headers: session }), 200, MeResponse)).user.id;

async function found(app: App, session: Headers, q: string) {
  const res = await app.request(`/search/messages?q=${encodeURIComponent(q)}`, { headers: session });
  const body = await expectJson(res, 200, MessageSearchResponse);
  return body.messages.map((message) => `${message.roomName} · ${message.author.name}: ${message.snippet}`);
}

// fails if: the search answers a message of a Room the person is not in, or of another workspace, or logs the query
it("searches only the Rooms the person reads in their workspace, with filters, and logs nothing of it", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await owner(app, deps, ada, "Acme");
  const launch = await createRoom(app, acme.session, "Product launch");
  const secret = await createRoom(app, acme.session, "Board");
  await post(app, acme.session, launch, "The pineapple launch is on Friday");
  await post(app, acme.session, secret, "Pineapple budget is secret");
  const beaSession = await signIn(deps, "google", bea);
  await joinWorkspace(deps, beaSession, fromPublicId("workspace", acme.workspace.id) ?? "", "member");
  await joinRoom(deps, beaSession, fromPublicId("room", launch) ?? "");
  await post(app, beaSession, launch, "Pineapple slides are ready");
  const globex = await owner(app, deps, zed, "Globex");
  await post(app, globex.session, await createRoom(app, globex.session, "Globex"), "Globex pineapple plan");

  expect((await found(app, beaSession, "pineapp")).sort()).toEqual([
    "Product launch · Ada: The pineapple launch is on Friday",
    "Product launch · Bea: Pineapple slides are ready",
  ]);
  expect(await found(app, beaSession, "pineapple from:ada")).toEqual([
    "Product launch · Ada: The pineapple launch is on Friday",
  ]);
  expect(await found(app, acme.session, "pineapple in:board")).toEqual(["Board · Ada: Pineapple budget is secret"]);
  expect(await found(app, globex.session, "pineapple")).toEqual(["Globex · Zed: Globex pineapple plan"]);
  expect(JSON.stringify(deps.logger.lines)).not.toContain("pineapple");

  expect((await app.request("/search/messages?q=pineapple")).status).toBe(401);
  const short = await app.request("/search/messages?q=p", { headers: acme.session });
  expect((await expectJson(short, 400, Problem)).code).toBe("validation_failed");
});

// fails if: "Waiting on you" shows a mention to someone else, or to another workspace, leaves it out of "Needs you" and
// its badge (#1156), tells it in Updates too, carries what was written, or keeps it once the Room is read past it
it("lists a direct mention in Needs you of the person until they read it, and nothing to anyone else", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await owner(app, deps, ada, "Acme");
  const launch = await createRoom(app, acme.session, "Product launch");
  const beaSession = await signIn(deps, "google", bea);
  await joinWorkspace(deps, beaSession, fromPublicId("workspace", acme.workspace.id) ?? "", "member");
  await joinRoom(deps, beaSession, fromPublicId("room", launch) ?? "");
  const beaId = await userIdOf(app, beaSession);
  const adaId = await userIdOf(app, acme.session);
  await post(app, acme.session, launch, "@Bea please review the deck", beaId);
  const globex = await owner(app, deps, zed, "Globex");

  const waiting = async (session: Headers) =>
    expectJson(await app.request("/waiting", { headers: session }), 200, WaitingOnYouResponse);
  const forBea = await waiting(beaSession);
  expect(forBea).toMatchObject({ needsYou: 1, updates: [], updatesSinceYouLeft: 0 });
  expect(forBea.mentions).toEqual([
    {
      roomId: launch,
      roomName: "Product launch",
      firstSeq: expect.any(Number),
      count: 1,
      mentionedBy: [{ type: "user", id: adaId, name: "Ada" }],
      lastAt: expect.any(String),
    },
  ]);
  expect(JSON.stringify(forBea)).not.toContain("review the deck");
  expect(await waiting(acme.session)).toMatchObject({ mentions: [], updates: [], needsYou: 0 });
  const nothing = {
    approvals: [],
    agentsWaiting: [],
    failures: [],
    mentions: [],
    updates: [],
    needsYou: 0,
    updatesSinceYouLeft: 0,
  };
  expect(await waiting(globex.session)).toEqual(nothing);

  const read = await app.request(`/rooms/${launch}/read`, {
    method: "POST",
    headers: json(beaSession),
    body: JSON.stringify({ seq: forBea.mentions[0]?.firstSeq }),
  });
  expect(read.status).toBe(204);
  expect(await waiting(beaSession)).toMatchObject({
    mentions: [],
    needsYou: 0,
    updates: [{ unread: 0, firstUnreadSeq: null, people: ["Ada"] }],
    updatesSinceYouLeft: 0,
  });
  expect((await app.request("/waiting")).status).toBe(401);
});

// fails if: a browser subscribes without the server's keys, with an endpoint that is not https, or another person's
// subscription is counted or removed
it("subscribes and unsubscribes the person's browser, only with keys and an https endpoint", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await owner(app, deps, ada, "Acme");
  const globex = await owner(app, deps, zed, "Globex");
  const settings = async (session: Headers, on = app) =>
    expectJson(await on.request("/push", { headers: session }), 200, PushSettingsResponse);
  const subscribe = (session: Headers, endpoint: string, on = app) =>
    on.request("/push/subscriptions", {
      method: "POST",
      headers: json(session),
      body: JSON.stringify({ endpoint, expirationTime: null, keys: { p256dh: "key", auth: "secret" } }),
    });

  expect(await settings(acme.session)).toEqual({
    available: true,
    publicKey: deps.webPush.publicKey,
    subscriptions: 0,
  });
  expect((await subscribe(acme.session, "https://push.test/ada")).status).toBe(204);
  expect((await subscribe(acme.session, "https://push.test/ada")).status).toBe(204);
  expect((await subscribe(acme.session, "http://push.test/plain")).status).toBe(400);
  expect((await subscribe(globex.session, "https://push.test/zed")).status).toBe(204);
  expect(await settings(acme.session)).toMatchObject({ subscriptions: 1 });

  // Another workspace's person cannot remove Ada's browser.
  const remove = (session: Headers, endpoint: string) =>
    app.request("/push/subscriptions", {
      method: "DELETE",
      headers: json(session),
      body: JSON.stringify({ endpoint }),
    });
  expect((await remove(globex.session, "https://push.test/ada")).status).toBe(204);
  expect(await settings(acme.session)).toMatchObject({ subscriptions: 1 });
  expect((await remove(acme.session, "https://push.test/ada")).status).toBe(204);
  expect(await settings(acme.session)).toMatchObject({ subscriptions: 0 });
  expect(await settings(globex.session)).toMatchObject({ subscriptions: 1 });

  const withoutKeys = createApp({ ...deps, webPush: undefined });
  expect(await settings(acme.session, withoutKeys)).toEqual({ available: false });
  const refused = await subscribe(acme.session, "https://push.test/ada", withoutKeys);
  expect((await expectJson(refused, 404, Problem)).code).toBe("push_unavailable");
  expect(JSON.stringify(deps.logger.lines)).not.toContain("push.test");
});
