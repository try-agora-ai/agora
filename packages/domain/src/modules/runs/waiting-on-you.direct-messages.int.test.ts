import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { markActiveInApp, subscribeToPush } from "../notifications/index.ts";
import { followAttention, markRoomRead, openDirectMessage, postMessage } from "../rooms/index.ts";
import { listWaitingOnYou } from "./waiting-on-you.ts";

// #1161: every message of a person in a direct message is for the other one: a line of Updates in their "Waiting on
// you", a notice on their channel and a generic browser notification, and nothing for anyone else.

type TestDeps = ReturnType<typeof makeTestDeps>;

const olga = { subject: "google-olga", email: "olga@acme.test", name: "Olga" };
const ana = { subject: "google-ana", email: "ana@acme.test", name: "Ana" };
const bruno = { subject: "google-bruno", email: "bruno@acme.test", name: "Bruno" };
const caio = { subject: "google-caio", email: "caio@acme.test", name: "Caio" };
const gil = { subject: "google-gil", email: "gil@globex.test", name: "Gil" };
const hana = { subject: "google-hana", email: "hana@globex.test", name: "Hana" };
const CANARY = "zebra-canary-5512";

const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

/**
 * Olga the Owner of Acme; Ana and Bruno, members, with a direct message; Caio, a third member. Gil, Owner of Globex,
 * with a direct message with Hana there.
 */
async function scenario() {
  const deps = makeTestDeps();
  const owner = (await ownerOfNewWorkspace(deps, olga)).auth;
  const anaAuth = (await personIn(deps, owner.workspaceId, ana, "member")).auth;
  const brunoAuth = (await personIn(deps, owner.workspaceId, bruno, "member")).auth;
  const caioAuth = (await personIn(deps, owner.workspaceId, caio, "member")).auth;
  const opened = await openDirectMessage(deps, anaAuth, { userId: brunoAuth.userId });
  if (!opened.ok) throw new Error(opened.error.code);
  const gilAuth = (await ownerOfNewWorkspace(deps, gil, "Globex")).auth;
  const hanaAuth = (await personIn(deps, gilAuth.workspaceId, hana, "member")).auth;
  const elsewhere = await openDirectMessage(deps, gilAuth, { userId: hanaAuth.userId });
  if (!elsewhere.ok) throw new Error(elsewhere.error.code);
  return {
    deps,
    owner,
    ana: anaAuth,
    bruno: brunoAuth,
    caio: caioAuth,
    gil: gilAuth,
    hana: hanaAuth,
    directId: opened.value.directMessage.id,
    elsewhereId: elsewhere.value.directMessage.id,
  };
}

async function write(deps: TestDeps, auth: AuthContext, roomId: string, text: string) {
  const posted = await postMessage(deps, auth, { roomId, eventId: randomUUID(), text });
  if (!posted.ok) throw new Error(posted.error.code);
  return posted.value.event.seq;
}

// fails if: a direct message's line reaches its author, a third person, the Owner or another workspace, or reading the
// direct message leaves its line in Updates
it("a message in a direct message is an update for the other person only, until they read it", async () => {
  const {
    deps,
    owner,
    ana: anaAuth,
    bruno: brunoAuth,
    caio: caioAuth,
    gil: gilAuth,
    hana: hanaAuth,
    directId,
    elsewhereId,
  } = await scenario();
  await write(deps, anaAuth, directId, "first");
  const last = await write(deps, anaAuth, directId, "second");
  await write(deps, gilAuth, elsewhereId, "in Globex");

  const forBruno = await listWaitingOnYou(deps, brunoAuth);
  expect(forBruno.updates).toEqual([
    {
      roomId: directId,
      roomName: null,
      directWith: { id: anaAuth.userId, name: "Ana" },
      lastSeq: 2,
      firstUnreadSeq: 1,
      unread: 2,
      count: 2,
      people: ["Ana"],
      story: [
        { name: "Ana", text: "first" },
        { name: "Ana", text: "second" },
      ],
      lastAt: expect.any(Date),
    },
  ]);
  expect(forBruno.updatesSinceYouLeft).toBe(2);
  // Updates are not in the badge of "Needs you".
  expect(forBruno.needsYou).toBe(0);
  for (const nobody of [anaAuth, caioAuth, owner]) expect((await listWaitingOnYou(deps, nobody)).updates).toEqual([]);
  // Globex's direct message is Hana's alone.
  expect((await listWaitingOnYou(deps, hanaAuth)).updates.map((each) => each.roomId)).toEqual([elsewhereId]);

  const read = await markRoomRead(deps, brunoAuth, { roomId: directId, seq: last });
  expect(read.ok).toBe(true);
  expect((await listWaitingOnYou(deps, brunoAuth)).updates).toEqual([]);
});

// fails if: the push of a direct message carries its text, reaches anyone but the other person, or reaches them while
// they have the app open
it("pushes the other person who sent a direct message, never what, and only while they are away", async () => {
  const { deps, owner, ana: anaAuth, bruno: brunoAuth, caio: caioAuth, directId } = await scenario();
  for (const [auth, endpoint] of [
    [owner, "https://push.test/olga"],
    [anaAuth, "https://push.test/ana"],
    [brunoAuth, "https://push.test/bruno"],
    [caioAuth, "https://push.test/caio"],
  ] as const) {
    const subscribed = await subscribeToPush(deps, auth, { endpoint, p256dh: "key", auth: "secret" });
    expect(subscribed.ok).toBe(true);
  }

  await write(deps, anaAuth, directId, `see this ${CANARY}`);
  expect(deps.webPush.sent).toEqual([
    {
      endpoint: "https://push.test/bruno",
      message: {
        title: "Agora",
        body: "Ana sent you a direct message",
        url: expect.stringMatching(/^\/rooms\/room_/),
        tag: expect.stringMatching(/^direct_message:room_/),
      },
    },
  ]);
  expect(JSON.stringify(deps.webPush.sent)).not.toContain(CANARY);

  // With the app open, Bruno is told in it, not by his browser.
  deps.webPush.sent.length = 0;
  await markActiveInApp(deps, brunoAuth);
  await write(deps, anaAuth, directId, "again");
  expect(deps.webPush.sent).toEqual([]);
});

// fails if: the other person's channel is not told of a message in their direct message, so their list and badge wait
// for the next poll
it("tells the other person's channel that their direct message has a new message", async () => {
  const { deps, ana: anaAuth, bruno: brunoAuth, directId } = await scenario();
  const heard = Promise.withResolvers<[string, string]>();
  stops.push(await followAttention(deps, brunoAuth, (roomId, kind) => heard.resolve([roomId, kind])));

  await write(deps, anaAuth, directId, "hello");

  expect(await heard.promise).toEqual([directId, "direct_message"]);
});
