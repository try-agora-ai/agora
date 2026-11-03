import type pg from "pg";
import { afterEach, expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { ok } from "../../platform/result.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { testWorker } from "../../testing/worker.ts";
import { appendEvent } from "./append-event.ts";
import { createRoom } from "./create-room.ts";
import { followRoom, type RoomFollow } from "./follow-room.ts";
import { announceRoomEvent, parseRoomNotice, roomChannel } from "./room-channel.ts";
import type { RoomEvent } from "./room-event.ts";
import { readRoomLiveState } from "./room-live.ts";

/** These tests write to the log directly: the permission of each operation is decided by its use case. */
const anyone = { authorize: async () => ok(undefined) };

type TestDeps = ReturnType<typeof makeTestDeps>;

const eventIdOf = (n: number) => `0199e5c2-7f3a-7b4c-8d5e-${n.toString().padStart(12, "0")}`;

/** Ada's Room in a new workspace, named after `subject` so two workspaces do not share people. */
async function adaRoom(deps: TestDeps, subject = "ada") {
  const ada = await ownerOfNewWorkspace(deps, {
    subject: `google-${subject}`,
    email: `${subject}@acme.test`,
    name: "Ada",
  });
  const room = await createRoom(deps, ada.auth, { name: "Product launch" });
  if (!room.ok) throw new Error(room.error.code);
  return { ada: ada.auth, roomId: room.value.id };
}

/**
 * `count` people of the Room's workspace, active members of it, written in one statement: signing in 50 people one
 * by one would take this test past Vitest's limit, and what is under test is the follow, not the sign-in.
 */
async function membersOf(roomId: string, count: number): Promise<AuthContext[]> {
  const { rows } = await testWorker().db.$client.query<{ user_id: string; workspace_id: string }>(
    `with people as (
       insert into "user" (id, name, email)
       select gen_random_uuid(), 'Member ' || n, 'member-' || n || '-' || $1::text || '@acme.test'
       from generate_series(1, $2::int) as n
       returning id
     ), in_workspace as (
       insert into workspace_member (id, workspace_id, user_id, role)
       select gen_random_uuid(), room.workspace_id, people.id, 'member' from people, room where room.id = $1::uuid
       returning user_id, workspace_id
     ), in_room as (
       insert into room_member (id, workspace_id, room_id, user_id, role, status, created_at)
       select gen_random_uuid(), workspace_id, $1::uuid, user_id, 'member', 'active', now() from in_workspace
     )
     select user_id, workspace_id from in_workspace`,
    [roomId, count],
  );
  return rows.map((row) => ({ userId: row.user_id, workspaceId: row.workspace_id, role: "member" }));
}

async function write(deps: TestDeps, ada: AuthContext, roomId: string, n: number): Promise<number> {
  const appended = await appendEvent(
    deps,
    ada,
    {
      roomId,
      eventId: eventIdOf(n),
      type: "message.posted",
      author: { type: "user", id: ada.userId },
      payload: { text: `message ${n}` },
    },
    anyone,
  );
  if (!appended.ok) throw new Error(appended.error.code);
  return appended.value.event.seq;
}

/**
 * Starts the follow and records the seqs it delivers and why it ended; `reached(seq)` resolves once it delivered up
 * to `seq`. `before` runs ahead of recording each delivery, as a browser that reads late.
 */
function record(follow: RoomFollow, before?: (events: RoomEvent[]) => Promise<void>) {
  const delivered: number[] = [];
  const ended = Promise.withResolvers<string>();
  const waiting: Array<{ seq: number; resolve: () => void }> = [];
  follow.start({
    async deliver(_roomId, events: RoomEvent[]) {
      await before?.(events);
      delivered.push(...events.map((event) => event.seq));
      const last = delivered.at(-1) ?? 0;
      for (const wait of waiting.filter((w) => w.seq <= last)) wait.resolve();
    },
    async end(_roomId, reason) {
      ended.resolve(reason);
    },
    fail(_roomId, error) {
      ended.reject(error);
    },
  });
  return {
    delivered,
    ended: ended.promise,
    reached(seq: number): Promise<void> {
      if ((delivered.at(-1) ?? 0) >= seq) return Promise.resolve();
      const { promise, resolve } = Promise.withResolvers<void>();
      waiting.push({ seq, resolve });
      return promise;
    },
  };
}

const opened: RoomFollow[] = [];

// #819: before the setup closes the test's pool. A follow left running reads on, and a read queued on the ended pool
// fails 5 s later, inside whichever test file this worker runs by then.
afterEach(async () => {
  await Promise.all(opened.splice(0).map((follow) => follow.stop()));
});

async function open(deps: TestDeps, person: AuthContext, roomId: string, lastSeenSeq?: number): Promise<RoomFollow> {
  const follow = await followRoom(deps, person, { roomId, lastSeenSeq });
  if (!follow.ok) throw new Error(follow.error.code);
  opened.push(follow.value);
  return follow.value;
}

/**
 * Writes `events` to the log after its last seq, and runs `also` (a change of membership), in one commit, as the
 * use cases commit a change with its event; returns the last seq. Written directly: what is under test is the reading.
 */
async function commitDirectly(
  roomId: string,
  authorId: string,
  events: Array<{ type: string; payload: object }>,
  also?: { sql: string; params: unknown[] },
): Promise<number> {
  const client = await testWorker().db.$client.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query<{ last_seq: number }>(
      "update room set last_seq = last_seq + $2 where id = $1 returning last_seq::int",
      [roomId, events.length],
    );
    const last = rows[0]?.last_seq ?? 0;
    for (const [i, event] of events.entries()) {
      const seq = last - events.length + i + 1;
      await client.query(
        `insert into room_event
           (id, workspace_id, room_id, seq, event_id, type, author_type, author_id, payload, created_at)
         select gen_random_uuid(), workspace_id, id, $2, gen_random_uuid(), $3, 'user', $4, $5::jsonb, now()
         from room where id = $1`,
        [roomId, seq, event.type, authorId, JSON.stringify(event.payload)],
      );
    }
    if (also) await client.query(also.sql, also.params);
    await client.query("commit");
    return last;
  } finally {
    client.release();
  }
}

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

/** How many follows each read of a Room served, from the domain's own log. */
const streamsPerRead = (deps: TestDeps) =>
  deps.logger.lines.filter((line) => line.msg === "room page read").map((line) => line.streams);

/** Counts every statement the pool's connections send while `counting` is on: the driver's own count. */
function countQueries(pool: pg.Pool) {
  const counted = new WeakSet<pg.PoolClient>();
  const state = { counting: false, queries: 0 };
  pool.on("acquire", (client) => {
    if (counted.has(client)) return;
    counted.add(client);
    const query = client.query;
    Object.defineProperty(client, "query", {
      value: (...args: unknown[]) => {
        if (state.counting) state.queries += 1;
        return Reflect.apply(query, client, args);
      },
    });
  });
  return state;
}

// fails if: each stream reads the log on its own, including when all deliveries precede the return of the write
it.each(["before", "after"] as const)(
  "50 streams cost at most 52 queries when delivery completes %s the write returns",
  async (deliveryOrder) => {
    const deps = makeTestDeps();
    const { ada, roomId } = await adaRoom(deps);
    const people = await membersOf(roomId, 50);
    const queries = countQueries(deps.db.$client);
    const follows: RoomFollow[] = [];
    for (const person of people) follows.push(await open(deps, person, roomId));
    const writeReturned = Promise.withResolvers<void>();
    let measuring = false;
    const streams = follows.map((follow) =>
      record(follow, async () => {
        if (measuring && deliveryOrder === "after") await writeReturned.promise;
      }),
    );
    // A first message, not counted: every follow has finished the read it starts with.
    const first = await write(deps, ada, roomId, 1);
    await Promise.all(streams.map((stream) => stream.reached(first)));
    const publish = deps.redis.publish;
    deps.redis.publish = async (channel, message) => {
      await publish(channel, message);
      const notice = parseRoomNotice(message);
      // The real Valkey delivers before appendEvent returns: counting only after write would miss every read.
      if (deliveryOrder === "before" && channel === roomChannel(roomId) && notice) {
        await Promise.all(streams.map((stream) => stream.reached(notice.seq)));
      }
    };
    try {
      measuring = true;
      queries.counting = true;
      const seq = await write(deps, ada, roomId, 2);
      writeReturned.resolve();
      await Promise.all(streams.map((stream) => stream.reached(seq)));
      await Promise.all(follows.map((follow) => follow.stop()));
      // Ending the pool waits for the reads still in flight, including an unwanted empty confirmation page.
      await deps.db.$client.end();
      queries.counting = false;

      expect(streams.map((stream) => stream.delivered)).toEqual(Array.from({ length: 50 }, () => [first, seq]));
      expect(queries.queries).toBeGreaterThan(0);
      expect(queries.queries).toBeLessThanOrEqual(52);
    } finally {
      deps.redis.publish = publish;
      writeReturned.resolve();
    }
  },
);

// fails if: a short nonempty page triggers another transaction just to confirm that the log is exhausted
it("a replay ending in a short page reads it once without an empty confirmation query", async () => {
  const deps = makeTestDeps();
  const { ada, roomId } = await adaRoom(deps);
  const seq = await write(deps, ada, roomId, 1);
  const queries = countQueries(deps.db.$client);
  const follow = await open(deps, ada, roomId, seq - 1);

  queries.counting = true;
  const stream = record(follow);
  await stream.reached(seq);
  await follow.stop();
  await deps.db.$client.end();
  queries.counting = false;

  expect(stream.delivered).toEqual([seq]);
  // BEGIN, membership snapshot, event page, COMMIT. The pool drains any extra read before this assertion.
  expect(queries.queries).toBe(4);
});

// fails if: a read shared by several follows decides access once for all of them, or misses the person's own
// member.suspended, so a member suspended and back in the same page receives what was written while suspended
it("in a page read for several streams, a member suspended and back gets nothing from their member.suspended on", async () => {
  const deps = makeTestDeps();
  const { ada, roomId } = await adaRoom(deps);
  const [bea, cal, dan] = await membersOf(roomId, 3);
  if (!bea || !cal || !dan) throw new Error("three members");
  const streams = [bea, cal, dan].map(async (person) => open(deps, person, roomId));
  const [beaStream, calStream, danStream] = (await Promise.all(streams)).map((follow) => record(follow));
  if (!beaStream || !calStream || !danStream) throw new Error("three streams");

  const last = await commitDirectly(roomId, ada.userId, [
    { type: "message.posted", payload: { text: "before" } },
    {
      type: "member.suspended",
      payload: {
        userId: bea.userId,
        name: "Bea",
        collections: [{ collectionId: "0199e5c2-7f3a-7b4c-8d5e-0000000000c1", name: "Sales" }],
      },
    },
    { type: "message.posted", payload: { text: "canary-7f3a" } },
    {
      type: "member.reinstated",
      payload: {
        userId: bea.userId,
        name: "Bea",
        collections: [{ collectionId: "0199e5c2-7f3a-7b4c-8d5e-0000000000c1", name: "Sales" }],
      },
    },
  ]);
  await announceRoomEvent(deps, { roomId, seq: last });
  await Promise.all([calStream.reached(last), danStream.reached(last)]);

  expect(await Promise.race([beaStream.ended, beaStream.reached(last).then(() => "delivered")])).toBe("suspended");
  expect(beaStream.delivered).toEqual([last - 3]);
  expect(calStream.delivered).toEqual(range(last - 3, last));
  expect(danStream.delivered).toEqual(range(last - 3, last));
  expect(streamsPerRead(deps)).toContain(3);
});

// fails if: the page of a replay shared with another follow is decided by that other person's membership, so a
// member removed in the middle of the replay receives the pages written after their removal
it("a member removed in the middle of a replay shared with another member gets nothing after the removal", async () => {
  const deps = makeTestDeps();
  const { ada, roomId } = await adaRoom(deps);
  const [bea, cal] = await membersOf(roomId, 2);
  if (!bea || !cal) throw new Error("two members");
  const page = Array.from({ length: 200 }, (_, i) => ({ type: "message.posted", payload: { text: `message ${i}` } }));
  const full = await commitDirectly(roomId, ada.userId, page);
  const [beaFollow, calFollow] = await Promise.all([open(deps, bea, roomId, 0), open(deps, cal, roomId, 0)]);
  if (!beaFollow || !calFollow) throw new Error("two follows");
  const written = Promise.withResolvers<number>();
  let removed = false;
  const beaStream = record(beaFollow, async () => {
    if (removed) return;
    removed = true;
    // Bea is removed while her first page is on its way, and the Room goes on without her.
    written.resolve(
      await commitDirectly(
        roomId,
        ada.userId,
        [
          { type: "member.removed", payload: { userId: bea.userId, name: "Bea" } },
          { type: "message.posted", payload: { text: "canary-7f3a" } },
        ],
        {
          sql: "update room_member set status = 'removed', removed_at = now() where user_id = $1",
          params: [bea.userId],
        },
      ),
    );
  });
  // Cal reads his next page once the removal is committed, as Bea does.
  const calStream = record(calFollow, async () => {
    await written.promise;
  });

  const last = await written.promise;
  await calStream.reached(last);

  expect(await Promise.race([beaStream.ended, beaStream.reached(last).then(() => "delivered")])).toBe("not_a_member");
  expect(beaStream.delivered).toEqual(range(1, full));
  expect(calStream.delivered).toEqual(range(1, last));
});

// fails if: the follows of a Room share a read by the Room alone, so one in replay gets the live page and skips what
// it had not seen, or one live gets the replay again
it("one stream in replay and one live each receive everything after their own position, in order and once", async () => {
  const deps = makeTestDeps();
  const { ada, roomId } = await adaRoom(deps);
  const [bea, cal] = await membersOf(roomId, 2);
  if (!bea || !cal) throw new Error("two members");
  const before = await commitDirectly(roomId, ada.userId, [
    { type: "message.posted", payload: { text: "one" } },
    { type: "message.posted", payload: { text: "two" } },
  ]);
  const [calFollow, beaFollow] = await Promise.all([open(deps, cal, roomId), open(deps, bea, roomId, 0)]);
  // Started together, so both ask for a page at the same moment, each after its own position.
  const calStream = record(calFollow);
  const beaStream = record(beaFollow);

  const third = await write(deps, ada, roomId, 3);
  await announceRoomEvent(deps, { roomId, seq: third });
  const last = await write(deps, ada, roomId, 4);
  await announceRoomEvent(deps, { roomId, seq: last });
  await Promise.all([beaStream.reached(last), calStream.reached(last)]);

  expect(beaStream.delivered).toEqual(range(1, last));
  expect(calStream.delivered).toEqual(range(before + 1, last));
});

// fails if: the follows share the read through the first person who asked, so a member is read as an Owner who is not
// in the Room and leaves the presence, or the Owner is counted present
it("an Owner who reads the Room without being a member receives its events in a shared read and is not present", async () => {
  const deps = makeTestDeps();
  const { ada, roomId } = await adaRoom(deps);
  const olga = await personIn(
    deps,
    ada.workspaceId,
    { subject: "google-olga", email: "olga@acme.test", name: "Olga" },
    "owner",
  );
  const [bea] = await membersOf(roomId, 1);
  if (!bea) throw new Error("one member");
  const stream = (person: AuthContext, n: number) =>
    followRoom(deps, person, { roomId, streamId: `0199e5c2-7f3a-7b4c-8d5e-00000000010${n}` });
  const olgaFollow = await stream(olga.auth, 1);
  const beaFollow = await stream(bea, 2);
  if (!olgaFollow.ok || !beaFollow.ok) throw new Error("two follows");
  // Olga asks first: a read decided by the first person's facts would take Bea for an Owner outside the Room.
  const olgaStream = record(olgaFollow.value);
  const beaStream = record(beaFollow.value);

  const seq = await write(deps, ada, roomId, 1);
  await announceRoomEvent(deps, { roomId, seq });
  await Promise.all([olgaStream.reached(seq), beaStream.reached(seq)]);

  expect(olgaStream.delivered).toEqual([seq]);
  expect(beaStream.delivered).toEqual([seq]);
  expect((await readRoomLiveState(deps, roomId)).present).toEqual([bea.userId]);
  expect(streamsPerRead(deps)).toContain(2);
  await Promise.all([olgaFollow.value.stop(), beaFollow.value.stop()]);
});

// fails if: the reads of a Room are put together by the Room id alone, so the Owner of another workspace who asks
// for that id at the same moment is read in the first workspace and is given its events
it("a read of a Room never serves someone of another workspace who asks for the same Room at the same time", async () => {
  const deps = makeTestDeps();
  const { ada, roomId } = await adaRoom(deps);
  const zed = await ownerOfNewWorkspace(deps, { subject: "google-zed", email: "zed@other.test", name: "Zed" }, "Other");
  const seq = await write(deps, ada, roomId, 1);

  const [theirs, outsider] = await Promise.all([
    deps.roomReaders.read(deps, ada, { roomId, after: 0 }),
    deps.roomReaders.read(deps, zed.auth, { roomId, after: 0 }),
  ]);

  expect(theirs.events.at(-1)?.seq).toBe(seq);
  expect(outsider).toEqual({ events: [], ended: "not_a_member", reading: false });
});

// fails if: the follows that share a read deliver one after the other, so a browser that does not read holds the
// delivery to everyone else in the Room
it("a stream whose browser does not read does not hold the others back", async () => {
  const deps = makeTestDeps();
  const { ada, roomId } = await adaRoom(deps);
  const [bea, cal, dan] = await membersOf(roomId, 3);
  if (!bea || !cal || !dan) throw new Error("three members");
  const stuck = Promise.withResolvers<void>();
  const beaStream = record(await open(deps, bea, roomId), () => stuck.promise);
  const calStream = record(await open(deps, cal, roomId));
  const danStream = record(await open(deps, dan, roomId));

  for (const n of [1, 2, 3]) {
    const seq = await write(deps, ada, roomId, n);
    await announceRoomEvent(deps, { roomId, seq });
    await Promise.all([calStream.reached(seq), danStream.reached(seq)]);
  }

  expect(calStream.delivered).toHaveLength(3);
  expect(danStream.delivered).toHaveLength(3);
  expect(beaStream.delivered).toEqual([]);
  stuck.resolve();
});
