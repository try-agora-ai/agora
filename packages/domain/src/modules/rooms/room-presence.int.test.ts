import { expect, it } from "vitest";
import { createRedisClient } from "../../platform/redis.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { joinRoom, leaveRoom } from "../../testing/join-room.ts";
import { joinWorkspace } from "../../testing/join-workspace.ts";
import { signIn } from "../../testing/sign-in.ts";
import { testWorker } from "../../testing/worker.ts";
import { resolveViewer } from "../identity/index.ts";
import { createRoom } from "./create-room.ts";
import { createWorkspaceWithDefaultRoom } from "./create-workspace-with-default-room.ts";
import { followRoom, type RoomFollow } from "./follow-room.ts";
import { readRoomLiveState, renewPresence, signalTyping } from "./room-live.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

/** What a Redis restart does to a Room: its presence and typing are gone. */
async function forgetLiveState(roomId: string) {
  const { redisUrl, redisPrefix } = testWorker();
  const client = createRedisClient(redisUrl, { reconnect: false });
  await client.connect();
  await client.del([`${redisPrefix}presence:${roomId}`, `${redisPrefix}typing:${roomId}`]);
  client.destroy();
}

/**
 * What the Valkey's own clock does to the presence of a Room once enough time passes: every key of it with an expiry
 * is gone, the set and anything kept beside it. `deps.clock` does not move the Valkey's time, so the test drops them.
 */
async function lapseServerExpiries(roomId: string) {
  const { redisUrl, redisPrefix } = testWorker();
  const client = createRedisClient(redisUrl, { reconnect: false });
  await client.connect();
  const keys = await client.keys(`${redisPrefix}presence:${roomId}*`);
  if (keys.length > 0) await client.del(keys);
  client.destroy();
}

async function authOf(deps: TestDeps, session: Headers) {
  const auth = (await resolveViewer(deps, session))?.auth;
  if (!auth) throw new Error("the person must act in a workspace");
  return auth;
}

/** Ada's Room, with Bea as an active member of it. */
async function roomWithBea(deps: TestDeps) {
  const adaSession = await signIn(deps, "google", { subject: "google-ada", email: "ada@acme.test", name: "Ada" });
  const viewer = await resolveViewer(deps, adaSession);
  if (!viewer) throw new Error("no viewer after signing in");
  const workspace = await createWorkspaceWithDefaultRoom(deps, viewer, { name: "Acme" });
  if (!workspace.ok) throw new Error(workspace.error.code);
  const ada = await authOf(deps, adaSession);
  const room = await createRoom(deps, ada, { name: "Product launch" });
  if (!room.ok) throw new Error(room.error.code);
  const beaSession = await signIn(deps, "google", { subject: "google-bea", email: "bea@acme.test", name: "Bea" });
  await joinWorkspace(deps, beaSession, ada.workspaceId, "member");
  await joinRoom(deps, beaSession, room.value.id);
  return { ada, bea: await authOf(deps, beaSession), beaSession, roomId: room.value.id };
}

const STREAM_1 = "0199e5c2-7f3a-7b4c-8d5e-000000000001";
const STREAM_2 = "0199e5c2-7f3a-7b4c-8d5e-000000000002";

/** A sink for a stream whose own deliveries the test does not look at. */
const QUIET = { deliver: async () => undefined, end: async () => undefined, fail: () => undefined };

/** Waits for a list to be given; fails after a few seconds with what was given. */
function recorder<T>() {
  const lists: T[][] = [];
  const waiters: Array<{ expected: string; resolve: () => void }> = [];
  return {
    lists,
    push(list: T[]) {
      lists.push(list);
      for (const waiter of waiters) if (JSON.stringify(list) === waiter.expected) waiter.resolve();
    },
    async until(list: T[]): Promise<void> {
      if (JSON.stringify(lists.at(-1)) === JSON.stringify(list)) return;
      const reached = Promise.withResolvers<void>();
      waiters.push({ expected: JSON.stringify(list), resolve: reached.resolve });
      const timer = setTimeout(
        () => reached.reject(new Error(`never given ${JSON.stringify(list)}: ${JSON.stringify(lists)}`)),
        3_000,
      );
      try {
        await reached.promise;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/** Starts a follow that records every list of people present and of people typing it is given. */
function watch(follow: RoomFollow) {
  const present = recorder<string>();
  const typing = recorder<{ type: "user" | "agent"; id: string }>();
  follow.start({
    deliver: async () => undefined,
    end: async () => undefined,
    fail(_roomId, error) {
      throw error;
    },
    async presence(_roomId, people) {
      present.push(people);
    },
    async typing(_roomId, authors) {
      typing.push(authors);
    },
  });
  return { lists: present.lists, until: present.until, typing };
}

async function open(deps: TestDeps, auth: Awaited<ReturnType<typeof authOf>>, roomId: string, streamId?: string) {
  const follow = await followRoom(deps, auth, { roomId, streamId });
  if (!follow.ok) throw new Error(follow.error.code);
  return follow.value;
}

// fails if: two tabs of the same person count as two presences, or closing one of them takes the person offline
it("two connections of the same person count as one presence, and the person leaves only when the last one closes", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId } = await roomWithBea(deps);
  const watcher = await open(deps, bea, roomId);
  const seen = watch(watcher);

  const firstTab = await open(deps, ada, roomId, STREAM_1);
  firstTab.start(QUIET);
  await seen.until([ada.userId]);
  const secondTab = await open(deps, ada, roomId, STREAM_2);
  secondTab.start(QUIET);
  expect((await readRoomLiveState(deps, roomId)).present).toEqual([ada.userId]);
  await firstTab.stop();
  expect((await readRoomLiveState(deps, roomId)).present).toEqual([ada.userId]);
  await secondTab.stop();
  expect((await readRoomLiveState(deps, roomId)).present).toEqual([]);
  await seen.until([]);

  expect(seen.lists).toEqual([[ada.userId], []]);
  await watcher.stop();
});

/** A clock the test moves forward by hand. */
function movableClock(iso: string) {
  let now = new Date(iso).getTime();
  return {
    now: () => new Date(now),
    advance(ms: number) {
      now += ms;
    },
  };
}

// fails if: presence never expires without a heartbeat, or the heartbeat does not keep it
it("a heartbeat keeps the person present, and without one the presence expires after 45 seconds", async () => {
  const clock = movableClock("2026-01-01T00:00:00.000Z");
  const deps = makeTestDeps({ clock });
  const { ada, bea, roomId } = await roomWithBea(deps);
  const watcher = await open(deps, bea, roomId);
  const seen = watch(watcher);
  const tab = await open(deps, ada, roomId, STREAM_1);
  tab.start(QUIET);
  await seen.until([ada.userId]);

  clock.advance(40_000);
  expect(await renewPresence(deps, ada, { streamId: STREAM_1, roomIds: [roomId] })).toEqual({
    ok: true,
    value: undefined,
  });
  clock.advance(40_000);
  expect((await readRoomLiveState(deps, roomId)).present).toEqual([ada.userId]);
  clock.advance(6_000);
  expect((await readRoomLiveState(deps, roomId)).present).toEqual([]);
  watcher.checkLive();
  await seen.until([]);

  expect(seen.lists).toEqual([[ada.userId], []]);
  await tab.stop();
  await watcher.stop();
});

// fails if: a heartbeat that arrives after its connection closed brings back a person with no connection open
it("a late heartbeat of a closed connection does not make the person present again", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId } = await roomWithBea(deps);
  const watcher = await open(deps, bea, roomId);
  const seen = watch(watcher);
  const tab = await open(deps, ada, roomId, STREAM_1);
  tab.start(QUIET);
  await seen.until([ada.userId]);
  await tab.stop();
  await seen.until([]);

  expect(await renewPresence(deps, ada, { streamId: STREAM_1, roomIds: [roomId] })).toEqual({
    ok: false,
    error: { code: "stream_not_found" },
  });

  expect((await readRoomLiveState(deps, roomId)).present).toEqual([]);
  await watcher.stop();
});

// fails if: a heartbeat of a closed connection brings the person back once any guard against late heartbeats has
// lapsed (#137, 2nd review: a seal of 45 s let the renewal through after it)
it("a heartbeat of a closed connection never makes the person present again, however long after the close", async () => {
  const clock = movableClock("2026-01-01T00:00:00.000Z");
  const deps = makeTestDeps({ clock });
  const { ada, bea, roomId } = await roomWithBea(deps);
  const watcher = await open(deps, bea, roomId);
  const seen = watch(watcher);
  const tab = await open(deps, ada, roomId, STREAM_1);
  tab.start(QUIET);
  await seen.until([ada.userId]);
  await tab.stop();
  await seen.until([]);

  clock.advance(10 * 60_000);
  await lapseServerExpiries(roomId);
  const renewed = await renewPresence(deps, ada, { streamId: STREAM_1, roomIds: [roomId] });

  expect((await readRoomLiveState(deps, roomId)).present).toEqual([]);
  expect(renewed).toEqual({ ok: false, error: { code: "stream_not_found" } });
  await watcher.stop();
});

// fails if: a non-member, or a person of another workspace, can make themself present in a Room
it("a heartbeat for a Room the person is not a member of is refused and makes nobody present", async () => {
  const deps = makeTestDeps();
  const { bea, roomId } = await roomWithBea(deps);
  const carlSession = await signIn(deps, "google", { subject: "google-carl", email: "carl@globex.test", name: "Carl" });
  const carlViewer = await resolveViewer(deps, carlSession);
  if (!carlViewer) throw new Error("no viewer after signing in");
  const globex = await createWorkspaceWithDefaultRoom(deps, carlViewer, { name: "Globex" });
  if (!globex.ok) throw new Error(globex.error.code);
  const carl = await authOf(deps, carlSession);
  const otherRoom = await createRoom(deps, carl, { name: "Elsewhere" });
  if (!otherRoom.ok) throw new Error(otherRoom.error.code);

  expect(await renewPresence(deps, carl, { streamId: STREAM_1, roomIds: [roomId] })).toEqual({
    ok: false,
    error: { code: "room_not_found" },
  });
  // A list with one Room of the person's own and one that is not is refused as a whole.
  expect(await renewPresence(deps, bea, { streamId: STREAM_2, roomIds: [roomId, otherRoom.value.id] })).toEqual({
    ok: false,
    error: { code: "room_not_found" },
  });

  expect((await readRoomLiveState(deps, roomId)).present).toEqual([]);
  expect((await readRoomLiveState(deps, otherRoom.value.id)).present).toEqual([]);
});

// fails if: after Redis loses the presence (a restart), a heartbeat recreates it, or reopening the stream does not
// bring the person back to the others
it("when Redis loses the presence, the heartbeat answers that the stream is unknown and reopening brings it back", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId } = await roomWithBea(deps);
  const watcher = await open(deps, bea, roomId);
  const seen = watch(watcher);
  const tab = await open(deps, ada, roomId, STREAM_1);
  tab.start(QUIET);
  await seen.until([ada.userId]);

  await forgetLiveState(roomId);
  watcher.checkLive();
  await seen.until([]);
  expect(await renewPresence(deps, ada, { streamId: STREAM_1, roomIds: [roomId] })).toEqual({
    ok: false,
    error: { code: "stream_not_found" },
  });
  expect((await readRoomLiveState(deps, roomId)).present).toEqual([]);
  // What the client does on that answer: it closes the stream and opens a new one, with a new id.
  await tab.stop();
  const reopened = await open(deps, ada, roomId, STREAM_2);
  reopened.start(QUIET);
  await seen.until([ada.userId]);

  expect(seen.lists).toEqual([[ada.userId], [], [ada.userId]]);
  await reopened.stop();
  await watcher.stop();
});

// fails if: a heartbeat late past the expiry of a live connection quietly makes it present again, instead of telling
// the client to reopen the stream
it("a heartbeat that comes after the presence expired answers that the stream is unknown, and reopening brings the person back", async () => {
  const clock = movableClock("2026-01-01T00:00:00.000Z");
  const deps = makeTestDeps({ clock });
  const { ada, bea, roomId } = await roomWithBea(deps);
  const watcher = await open(deps, bea, roomId);
  const seen = watch(watcher);
  const tab = await open(deps, ada, roomId, STREAM_1);
  tab.start(QUIET);
  await seen.until([ada.userId]);

  clock.advance(46_000);
  const renewed = await renewPresence(deps, ada, { streamId: STREAM_1, roomIds: [roomId] });

  expect((await readRoomLiveState(deps, roomId)).present).toEqual([]);
  expect(renewed).toEqual({ ok: false, error: { code: "stream_not_found" } });
  watcher.checkLive();
  await seen.until([]);
  await tab.stop();
  const reopened = await open(deps, ada, roomId, STREAM_2);
  reopened.start(QUIET);
  await seen.until([ada.userId]);
  expect(seen.lists).toEqual([[ada.userId], [], [ada.userId]]);
  await reopened.stop();
  await watcher.stop();
});

// fails if: the others do not see who is typing, the person sees themself, or the state outlives a stop or its expiry
it("the others see who is typing until the person stops or 5 seconds pass without a signal, and the person never sees themself", async () => {
  const clock = movableClock("2026-01-01T00:00:00.000Z");
  const deps = makeTestDeps({ clock });
  const { ada, bea, roomId } = await roomWithBea(deps);
  const beaFollow = await open(deps, bea, roomId, STREAM_1);
  const beaView = watch(beaFollow);
  const adaFollow = await open(deps, ada, roomId, STREAM_2);
  const adaView = watch(adaFollow);
  await adaView.until([ada.userId, bea.userId].sort());
  const adaTyping = [{ type: "user", id: ada.userId }] as const;

  expect(await signalTyping(deps, ada, { roomId, typing: true })).toEqual({ ok: true, value: { accepted: true } });
  await beaView.typing.until([...adaTyping]);
  expect(await signalTyping(deps, ada, { roomId, typing: false })).toEqual({ ok: true, value: { accepted: true } });
  await beaView.typing.until([]);
  clock.advance(3_000);
  expect(await signalTyping(deps, ada, { roomId, typing: true })).toEqual({ ok: true, value: { accepted: true } });
  await beaView.typing.until([...adaTyping]);
  clock.advance(4_000);
  expect((await readRoomLiveState(deps, roomId)).typing).toEqual([...adaTyping]);
  clock.advance(1_001);
  expect((await readRoomLiveState(deps, roomId)).typing).toEqual([]);
  // An expiry announces nothing: the stream checks on a timer, called here by hand.
  beaFollow.checkLive();
  await beaView.typing.until([]);

  expect(beaView.typing.lists).toEqual([[...adaTyping], [], [...adaTyping], []]);
  expect(adaView.typing.lists).toEqual([]);
  await Promise.all([beaFollow.stop(), adaFollow.stop()]);
});

// fails if: a person outside the Room can make the members see them typing
it("a typing signal from a person who is not a member is refused and reaches nobody", async () => {
  const deps = makeTestDeps();
  const { ada, roomId } = await roomWithBea(deps);
  const carlSession = await signIn(deps, "google", { subject: "google-carl", email: "carl@globex.test", name: "Carl" });
  const carlViewer = await resolveViewer(deps, carlSession);
  if (!carlViewer) throw new Error("no viewer after signing in");
  const globex = await createWorkspaceWithDefaultRoom(deps, carlViewer, { name: "Globex" });
  if (!globex.ok) throw new Error(globex.error.code);
  const carl = await authOf(deps, carlSession);

  expect(await signalTyping(deps, carl, { roomId, typing: true })).toEqual({
    ok: false,
    error: { code: "room_not_found" },
  });

  expect((await readRoomLiveState(deps, roomId)).typing).toEqual([]);
  expect(await signalTyping(deps, ada, { roomId, typing: true })).toEqual({ ok: true, value: { accepted: true } });
  expect((await readRoomLiveState(deps, roomId)).typing).toEqual([{ type: "user", id: ada.userId }]);
});

// fails if: a person taken out of the Room still receives who is present or typing in it
it("a person taken out of the Room receives no presence or typing after it, and the follow ends", async () => {
  const deps = makeTestDeps();
  const { ada, bea, beaSession, roomId } = await roomWithBea(deps);
  const ended = Promise.withResolvers<void>();
  const given: string[] = [];
  const beaFollow = await open(deps, bea, roomId);
  beaFollow.start({
    deliver: async () => undefined,
    end: async () => ended.resolve(),
    fail(_roomId, error) {
      ended.reject(error);
    },
    async presence(_roomId, people) {
      given.push(`presence ${people.join(",")}`);
      ended.resolve();
    },
    async typing(_roomId, authors) {
      given.push(`typing ${authors.map((author) => author.id).join(",")}`);
      ended.resolve();
    },
  });
  // Taking a member out writes nothing to the log yet, so only the live state can reach the follow.
  await leaveRoom(deps, beaSession, roomId);

  expect(await signalTyping(deps, ada, { roomId, typing: true })).toEqual({ ok: true, value: { accepted: true } });
  await ended.promise;

  expect(given).toEqual([]);
  await beaFollow.stop();
});

// fails if: the server accepts typing signals faster than one every 2 seconds per person
it("a second typing signal within 2 seconds is dropped on the server and counted", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId } = await roomWithBea(deps);

  const first = await signalTyping(deps, ada, { roomId, typing: true });
  const second = await signalTyping(deps, ada, { roomId, typing: true });
  const fromBea = await signalTyping(deps, bea, { roomId, typing: true });

  expect([first, second, fromBea]).toEqual([
    { ok: true, value: { accepted: true } },
    { ok: true, value: { accepted: false } },
    { ok: true, value: { accepted: true } },
  ]);
  expect(deps.logger.lines.filter((line) => line.msg === "typing signal dropped").length).toBe(1);
});

/** A fingerprint of every row of every table of this worker's database. */
async function databaseFingerprint(): Promise<Record<string, string>> {
  const { db } = testWorker();
  const tables = await db.$client.query<{ name: string }>(
    "select tablename as name from pg_tables where schemaname = 'public' order by tablename",
  );
  const fingerprint: Record<string, string> = {};
  for (const { name } of tables.rows) {
    const rows = await db.$client.query<{ hash: string }>(
      `select md5(coalesce(string_agg(t::text, ',' order by t::text), '')) as hash from "${name}" t`,
    );
    fingerprint[name] = rows.rows[0]?.hash ?? "";
  }
  return fingerprint;
}

// fails if: presence or typing writes anything to Postgres, the Room's log included
it("presence and typing write nothing to Postgres", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId } = await roomWithBea(deps);
  const before = await databaseFingerprint();

  const beaView = watch(await open(deps, bea, roomId, STREAM_1));
  const tab = await open(deps, ada, roomId, STREAM_2);
  tab.start(QUIET);
  await beaView.until([ada.userId, bea.userId].sort());
  expect(await renewPresence(deps, ada, { streamId: STREAM_2, roomIds: [roomId] })).toEqual({
    ok: true,
    value: undefined,
  });
  expect(await signalTyping(deps, ada, { roomId, typing: true })).toEqual({ ok: true, value: { accepted: true } });
  await beaView.typing.until([{ type: "user", id: ada.userId }]);
  expect(await signalTyping(deps, ada, { roomId, typing: false })).toEqual({ ok: true, value: { accepted: true } });
  await beaView.typing.until([]);
  await tab.stop();
  await beaView.until([bea.userId]);

  expect(await databaseFingerprint()).toEqual(before);
});
