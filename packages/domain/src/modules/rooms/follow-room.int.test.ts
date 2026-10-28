import { expect, it } from "vitest";
import { ok } from "../../platform/result.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { joinRoom, leaveRoom } from "../../testing/join-room.ts";
import { joinWorkspace } from "../../testing/join-workspace.ts";
import { signIn } from "../../testing/sign-in.ts";
import { testWorker } from "../../testing/worker.ts";
import { resolveViewer } from "../identity/index.ts";
import { appendEvent } from "./append-event.ts";
import { createRoom } from "./create-room.ts";
import { createWorkspaceWithDefaultRoom } from "./create-workspace-with-default-room.ts";
import { followRoom } from "./follow-room.ts";
import { postMessage } from "./post-message.ts";
import { removeRoomMember } from "./remove-room-member.ts";
import { announceRoomEvent } from "./room-channel.ts";
import { signalTyping } from "./room-live.ts";

/** These tests write to the log directly: the permission of each operation is decided by its use case. */
const anyone = { authorize: async () => ok(undefined) };

type TestDeps = ReturnType<typeof makeTestDeps>;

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
  return { ada, adaSession, bea: await authOf(deps, beaSession), beaSession, roomId: room.value.id };
}

const eventIdOf = (n: number) => `0199e5c2-7f3a-7b4c-8d5e-${n.toString().padStart(12, "0")}`;

// fails if: expiry between ready's snapshot and start is compared to empty lists instead of the snapshot
it("a live snapshot becomes the baseline for subsequent expiry notifications", async () => {
  let now = Date.parse("2026-01-01T00:00:00.000Z");
  const deps = makeTestDeps({ clock: { now: () => new Date(now) } });
  const { ada, bea, roomId } = await roomWithBea(deps);
  await signalTyping(deps, ada, { roomId, typing: true });
  await signalTyping(deps, bea, { roomId, typing: true });
  const follow = await followRoom(deps, ada, { roomId, streamId: "0199e5c2-7f3a-7b4c-8d5e-00000000000a" });
  if (!follow.ok) throw new Error(follow.error.code);
  const typing: unknown[] = [];
  const presence: unknown[] = [];
  try {
    expect(await follow.value.snapshotLive()).toEqual({
      present: [ada.userId],
      typing: [{ type: "user", id: bea.userId }],
    });
    now += 46_000;
    follow.value.start({
      deliver: async () => undefined,
      end: async () => undefined,
      fail: (_roomId, error) => {
        throw error;
      },
      typing: async (_roomId, authors) => {
        typing.push(authors);
      },
      presence: async (_roomId, people) => {
        presence.push(people);
      },
    });
    await expect.poll(() => typing).toEqual([[]]);
    expect(presence).toEqual([[]]);
  } finally {
    await follow.value.stop();
  }
});

// fails if: the ready snapshot suppresses the initial notifications used by clients that only consume changes
it("a snapshot preserves the initial live notifications and subsequent expirations", async () => {
  let now = Date.parse("2026-01-01T00:00:00.000Z");
  const deps = makeTestDeps({ clock: { now: () => new Date(now) } });
  const { ada, bea, roomId } = await roomWithBea(deps);
  await signalTyping(deps, bea, { roomId, typing: true });
  const follow = await followRoom(deps, ada, { roomId, streamId: "0199e5c2-7f3a-7b4c-8d5e-00000000000a" });
  if (!follow.ok) throw new Error(follow.error.code);
  const typing: unknown[] = [];
  const presence: unknown[] = [];
  try {
    await follow.value.snapshotLive();
    follow.value.start({
      deliver: async () => undefined,
      end: async () => undefined,
      fail: (_roomId, error) => {
        throw error;
      },
      typing: async (_roomId, authors) => {
        typing.push(authors);
      },
      presence: async (_roomId, people) => {
        presence.push(people);
      },
    });
    await expect.poll(() => typing).toEqual([[{ type: "user", id: bea.userId }]]);
    expect(presence).toEqual([[ada.userId]]);
    now += 46_000;
    follow.value.checkLive();
    await expect.poll(() => typing).toEqual([[{ type: "user", id: bea.userId }], []]);
    expect(presence).toEqual([[ada.userId], []]);
  } finally {
    await follow.value.stop();
  }
});

// fails if: a member removed after opening can still obtain the live state from ready
it("a live snapshot reveals nobody after the recipient leaves the Room", async () => {
  const deps = makeTestDeps();
  const { ada, bea, beaSession, roomId } = await roomWithBea(deps);
  await signalTyping(deps, ada, { roomId, typing: true });
  const follow = await followRoom(deps, bea, { roomId });
  if (!follow.ok) throw new Error(follow.error.code);
  try {
    await leaveRoom(deps, beaSession, roomId);
    expect(await follow.value.snapshotLive()).toEqual({ present: [], typing: [] });
  } finally {
    await follow.value.stop();
  }
});

// fails if: unavailable ephemeral state prevents ready and the Room log from being delivered
it("a live snapshot degrades to empty lists when Valkey is unavailable", async () => {
  const deps = makeTestDeps();
  const { ada, roomId } = await roomWithBea(deps);
  const follow = await followRoom(deps, ada, { roomId });
  if (!follow.ok) throw new Error(follow.error.code);
  try {
    await deps.redis.close();
    await expect(follow.value.snapshotLive()).resolves.toEqual({ present: [], typing: [] });
    expect(deps.logger.lines.some((line) => line.msg === "room live state failed")).toBe(true);
  } finally {
    await follow.value.stop();
  }
});

// fails if: a replay longer than one page checks membership only once, so a person removed while it runs still
// receives what was written after the removal
it("a member removed during a long replay receives nothing after the page in which they were removed", async () => {
  const deps = makeTestDeps();
  const { ada, bea, beaSession, roomId } = await roomWithBea(deps);
  const write = async (n: number) => {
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
  };
  // A full page of the log in one statement, as appendEvent would leave it (seq 1 to 200, last_seq 200). Written
  // directly because 200 calls to appendEvent took this test past Vitest's limit in CI (#160); what is under test
  // is the replay, not the writer.
  await testWorker().db.$client.query(
    `with page as (
       insert into room_event (id, workspace_id, room_id, seq, event_id, type, author_type, author_id, payload, created_at)
       select gen_random_uuid(), workspace_id, id, n, ('0199e5c2-7f3a-7b4c-8d5e-' || lpad(n::text, 12, '0'))::uuid,
         'message.posted', 'user', $2, jsonb_build_object('text', 'message ' || n), now()
       from room, generate_series(1, 200) as n where room.id = $1
     )
     update room set last_seq = 200 where id = $1`,
    [roomId, ada.userId],
  );

  const follow = await followRoom(deps, bea, { roomId, lastSeenSeq: 0 });
  if (!follow.ok) throw new Error(follow.error.code);
  const delivered: number[] = [];
  const ended = Promise.withResolvers<string>();
  follow.value.start({
    async deliver(_roomId, events) {
      if (delivered.length === 0) {
        // Bea leaves while the first page is on its way, and the Room goes on without her.
        await leaveRoom(deps, beaSession, roomId);
        await write(201);
        await write(202);
      }
      delivered.push(...events.map((event) => event.seq));
    },
    async end(_roomId, reason) {
      ended.resolve(reason);
    },
    fail(_roomId, error) {
      ended.reject(error);
    },
  });

  expect(await ended.promise).toBe("not_a_member");
  expect(delivered).toEqual(Array.from({ length: 200 }, (_, i) => i + 1));
  await follow.value.stop();
});

// fails if: removing a member does not end their follow, so the next event of the Room still reaches them
it("a member removed by an admin stops receiving at once: their follow ends and the next message is not delivered", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId } = await roomWithBea(deps);
  const follow = await followRoom(deps, bea, { roomId });
  if (!follow.ok) throw new Error(follow.error.code);
  const delivered: string[] = [];
  const ended = Promise.withResolvers<string>();
  follow.value.start({
    async deliver(_roomId, events) {
      delivered.push(...events.map((event) => event.type));
    },
    async end(_roomId, reason) {
      ended.resolve(reason);
    },
    fail(_roomId, error) {
      ended.reject(error);
    },
  });

  const removed = await removeRoomMember(deps, ada, { roomId, eventId: eventIdOf(1), userId: bea.userId });
  expect(removed.ok).toBe(true);
  expect(await ended.promise).toBe("not_a_member");
  const posted = await postMessage(deps, ada, { roomId, eventId: eventIdOf(2), text: "after Bea left" });
  expect(posted.ok).toBe(true);

  expect(delivered).toEqual([]);
  await follow.value.stop();
});

// fails if: membership is checked in one read and the log is read in another, so a removal committed between the
// two lets the removed person receive the removal and what was written after it
it("a removal committed between the membership check and the read of the log delivers nothing written after it", async () => {
  const deps = makeTestDeps();
  const { ada, bea, roomId } = await roomWithBea(deps);
  const posted = await postMessage(deps, ada, { roomId, eventId: eventIdOf(1), text: "Before" });
  expect(posted.ok).toBe(true);
  const follow = await followRoom(deps, bea, { roomId, lastSeenSeq: 0 });
  if (!follow.ok) throw new Error(follow.error.code);
  const holder = await testWorker().db.$client.connect();
  const locked = Promise.withResolvers<void>();
  const delivered: string[] = [];
  const ended = Promise.withResolvers<string>();
  follow.value.start({
    async deliver(_roomId, events) {
      delivered.push(...events.map((event) => (event.type === "message.posted" ? event.payload.text : event.type)));
      if (delivered.length > 1) return;
      // The next read of the log passes its membership check (Bea is still in) and then waits for this lock. A page
      // shorter than the limit ends the read (#517), so the notice of what is about to be written wakes it.
      await holder.query("begin");
      await holder.query("lock table room_event in access exclusive mode");
      await announceRoomEvent(deps, { roomId, seq: 2 });
      locked.resolve();
    },
    async end(_roomId, reason) {
      ended.resolve(reason);
    },
    fail(_roomId, error) {
      ended.reject(error);
    },
  });

  try {
    await locked.promise;
    await expect
      .poll(
        async () =>
          (
            await testWorker().db.$client.query<{ n: number }>(
              `select count(*)::int as n from pg_stat_activity
               where datname = current_database() and wait_event_type = 'Lock'`,
            )
          ).rows[0]?.n,
        { timeout: 5_000, interval: 10 },
      )
      .toBe(1);
    // While that read waits: Bea is removed and Ada writes again, in one commit. Written directly because the
    // writers go through appendEvent, which would wait for the same lock.
    await holder.query(
      `update room_member set status = 'removed', removed_at = now() where room_id = $1 and user_id = $2`,
      [roomId, bea.userId],
    );
    const insertEvent = `insert into room_event
        (id, workspace_id, room_id, seq, event_id, type, author_type, author_id, payload, created_at)
      select gen_random_uuid(), workspace_id, id, $2, $3, $4, 'user', $5, $6::jsonb, now() from room where id = $1`;
    await holder.query(insertEvent, [
      roomId,
      2,
      eventIdOf(2),
      "member.removed",
      ada.userId,
      JSON.stringify({ userId: bea.userId, name: "Bea" }),
    ]);
    await holder.query(insertEvent, [
      roomId,
      3,
      eventIdOf(3),
      "message.posted",
      ada.userId,
      JSON.stringify({ text: "Private after removal" }),
    ]);
    await holder.query("update room set last_seq = 3 where id = $1", [roomId]);
    await holder.query("commit");
  } finally {
    holder.release();
  }
  await announceRoomEvent(deps, { roomId, seq: 3 });

  expect(await ended.promise).toBe("not_a_member");
  expect(delivered).toEqual(["Before"]);
  await follow.value.stop();
});
