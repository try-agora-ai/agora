import type pg from "pg";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { createRedis } from "../../platform/redis.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { probeRedis } from "../../testing/redis-probe.ts";
import { testWorker } from "../../testing/worker.ts";
import { createRoom } from "./create-room.ts";
import { followRoom } from "./follow-room.ts";
import { enterPresence, signalTyping } from "./room-live.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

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

// fails if: each stream rereads the ephemeral state or checks membership in a separate query
it("a typing change for 50 streams reads the live state once and shares the membership snapshot", async () => {
  const probe = await probeRedis(testWorker().redisUrl);
  const redis = createRedis({ url: probe.url, keyPrefix: testWorker().redisPrefix });
  const deps = makeTestDeps({ redis });
  try {
    const { ada, roomId } = await adaRoom(deps);
    const people = await membersOf(roomId, 50);
    await enterPresence(deps, ada, { roomId, streamId: "initial" });
    const queries = countQueries(deps.db.$client);
    const follows = await Promise.all(
      people.map(async (person) => {
        const result = await followRoom(deps, person, { roomId });
        if (!result.ok) throw new Error(result.error.code);
        return result.value;
      }),
    );
    const initial = follows.map(() => Promise.withResolvers<void>());
    const changed = follows.map(() => Promise.withResolvers<void>());
    for (const [i, follow] of follows.entries()) {
      follow.start({
        deliver: async () => undefined,
        end: async () => undefined,
        fail: (_roomId, error) => {
          throw error;
        },
        presence: async () => {
          initial[i]?.resolve();
        },
        typing: async (_roomId, authors) => {
          expect(authors).toEqual([{ type: "user", id: ada.userId }]);
          changed[i]?.resolve();
        },
      });
    }
    await Promise.all(initial.map((one) => one.promise));
    await expect.poll(() => deps.logger.lines.filter((line) => line.msg === "room page read").length).toBe(1);
    const before = probe.commands().length;
    queries.counting = true;
    try {
      expect(await signalTyping(deps, ada, { roomId, typing: true })).toEqual({ ok: true, value: { accepted: true } });
      await Promise.all(changed.map((one) => one.promise));
      await Promise.all(follows.map((follow) => follow.stop()));
      await deps.db.$client.end();
      queries.counting = false;
      expect(
        probe
          .commands()
          .slice(before)
          .filter((command) => command === "EVAL" || command === "ZRANGEBYSCORE"),
      ).toEqual(["EVAL"]);
      // One query authorizes the POST; delivery is BEGIN, all memberships, COMMIT, with no event-page read.
      expect(queries.queries).toBe(4);
    } finally {
      await Promise.all(follows.map((follow) => follow.stop()));
    }
  } finally {
    await redis.close();
    await probe.close();
  }
});

// fails if: ready bypasses the shared reader, omits live state, or reuses access after removal
it("50 ready snapshots share one live read and recheck each recipient before the next snapshot", async () => {
  const probe = await probeRedis(testWorker().redisUrl);
  const redis = createRedis({ url: probe.url, keyPrefix: testWorker().redisPrefix });
  const deps = makeTestDeps({ redis });
  const follows: Awaited<ReturnType<typeof followRoom>>[] = [];
  try {
    const { ada, roomId } = await adaRoom(deps);
    const people = await membersOf(roomId, 50);
    await enterPresence(deps, ada, { roomId, streamId: "initial" });
    await signalTyping(deps, ada, { roomId, typing: true });
    follows.push(...(await Promise.all(people.map((auth) => followRoom(deps, auth, { roomId })))));
    const queries = countQueries(deps.db.$client);
    const before = probe.commands().filter((command) => command === "EVAL").length;
    queries.counting = true;
    const snapshots = await Promise.all(
      follows.map((follow) => {
        if (!follow.ok) throw new Error(follow.error.code);
        return follow.value.snapshotLive();
      }),
    );
    queries.counting = false;
    for (const snapshot of snapshots) {
      expect(snapshot).toEqual({ present: [ada.userId], typing: [{ type: "user", id: ada.userId }] });
    }
    expect(
      probe
        .commands()
        .filter((command) => command === "EVAL")
        .slice(before),
    ).toEqual(["EVAL"]);
    expect(queries.queries).toBe(3);

    const [removed] = people;
    const [follow] = follows;
    if (!removed || !follow?.ok) throw new Error("one member follow");
    await testWorker().db.$client.query(
      "delete from room_member where workspace_id = $1 and room_id = $2 and user_id = $3",
      [ada.workspaceId, roomId, removed.userId],
    );
    expect(await follow.value.snapshotLive()).toEqual({ present: [], typing: [] });
  } finally {
    await Promise.all(follows.map((follow) => (follow.ok ? follow.value.stop() : undefined)));
    await redis.close();
    await probe.close();
  }
});

// fails if: initial compatibility frames reuse ready's permission after the recipient leaves
it("initial live notifications recheck access after ready even when the lists did not change", async () => {
  const deps = makeTestDeps();
  const { ada, roomId } = await adaRoom(deps);
  const [bea] = await membersOf(roomId, 1);
  if (!bea) throw new Error("one member");
  await enterPresence(deps, ada, { roomId, streamId: "initial" });
  await signalTyping(deps, ada, { roomId, typing: true });
  const follow = await followRoom(deps, bea, { roomId });
  if (!follow.ok) throw new Error(follow.error.code);
  const ended = Promise.withResolvers<void>();
  const presence: unknown[] = [];
  const typing: unknown[] = [];
  try {
    expect(await follow.value.snapshotLive()).toEqual({
      present: [ada.userId],
      typing: [{ type: "user", id: ada.userId }],
    });
    await testWorker().db.$client.query(
      "delete from room_member where workspace_id = $1 and room_id = $2 and user_id = $3",
      [ada.workspaceId, roomId, bea.userId],
    );
    follow.value.start({
      deliver: async () => undefined,
      end: async () => ended.resolve(),
      fail: (_roomId, error) => ended.reject(error),
      presence: async (_roomId, people) => {
        presence.push(people);
      },
      typing: async (_roomId, authors) => {
        typing.push(authors);
      },
    });
    await ended.promise;
    expect(presence).toEqual([]);
    expect(typing).toEqual([]);
  } finally {
    await follow.value.stop();
  }
});

// fails if: the live reader shares a snapshot across workspaces or returns state to someone denied access
it("the shared live read gives no presence or typing to the Owner of another workspace", async () => {
  const deps = makeTestDeps();
  const { ada, roomId } = await adaRoom(deps);
  const zed = await ownerOfNewWorkspace(deps, { subject: "google-zed", email: "zed@other.test", name: "Zed" }, "Other");
  await enterPresence(deps, ada, { roomId, streamId: "initial" });
  await signalTyping(deps, ada, { roomId, typing: true });

  const [member, outsider] = await Promise.all([
    deps.roomReaders.readLive(deps, ada, roomId),
    deps.roomReaders.readLive(deps, zed.auth, roomId),
  ]);

  expect(member.state).toEqual({ present: [ada.userId], typing: [{ type: "user", id: ada.userId }] });
  expect(outsider).toEqual({ state: { present: [], typing: [] }, reading: false, ended: "not_a_member" });
});

// fails if: one person's permission is reused for everyone, a reader is counted present, or access is cached
it("an Owner reads shared live state without presence and every person's current access is checked again", async () => {
  const deps = makeTestDeps();
  const { ada, roomId } = await adaRoom(deps);
  const [bea] = await membersOf(roomId, 1);
  if (!bea) throw new Error("one member");
  const olga = await personIn(
    deps,
    ada.workspaceId,
    { subject: "google-olga", email: "olga@acme.test", name: "Olga" },
    "owner",
  );
  const outsider = await personIn(
    deps,
    ada.workspaceId,
    {
      subject: "google-zed",
      email: "zed@acme.test",
      name: "Zed",
    },
    "member",
  );
  const ownerFollow = await followRoom(deps, olga.auth, { roomId, streamId: "owner" });
  const memberFollow = await followRoom(deps, bea, { roomId, streamId: "member" });
  if (!ownerFollow.ok || !memberFollow.ok) throw new Error("two follows");
  try {
    await signalTyping(deps, bea, { roomId, typing: true });
    const [owner, member, denied] = await Promise.all([
      deps.roomReaders.readLive(deps, olga.auth, roomId),
      deps.roomReaders.readLive(deps, bea, roomId),
      deps.roomReaders.readLive(deps, outsider.auth, roomId),
    ]);
    expect(owner).toEqual({
      state: { present: [bea.userId], typing: [{ type: "user", id: bea.userId }] },
      reading: true,
    });
    expect(member).toEqual({ state: owner.state, reading: false });
    expect(denied).toEqual({ state: { present: [], typing: [] }, reading: false, ended: "not_a_member" });

    // No Room notice or event: the next check must read the role and membership from Postgres again.
    await testWorker().db.$client.query(
      "update workspace_member set role = 'member' where workspace_id = $1 and user_id = $2",
      [ada.workspaceId, olga.auth.userId],
    );
    await testWorker().db.$client.query(
      "update room_member set status = 'suspended', suspended_at = now() where workspace_id = $1 and room_id = $2 and user_id = $3",
      [ada.workspaceId, roomId, bea.userId],
    );
    let rechecked = false;
    const next = Promise.all([
      deps.roomReaders.readLive(deps, olga.auth, roomId),
      deps.roomReaders.readLive(deps, bea, roomId),
    ]).then((pages) => {
      rechecked = true;
      return pages;
    });
    await expect.poll(() => rechecked).toBe(true);
    const [lostRole, suspended] = await next;
    expect(lostRole).toEqual({ state: { present: [], typing: [] }, reading: false, ended: "not_a_member" });
    expect(suspended).toEqual({ state: { present: [], typing: [] }, reading: false, ended: "suspended" });
  } finally {
    await Promise.all([ownerFollow.value.stop(), memberFollow.value.stop()]);
  }
});

// fails if: a role change committed between two checks changes the snapshot of the second person's permission
it("every person's live permission is decided in the same Postgres snapshot", async () => {
  const deps = makeTestDeps();
  const { ada, roomId } = await adaRoom(deps);
  const olga = await personIn(
    deps,
    ada.workspaceId,
    { subject: "google-olga", email: "olga@acme.test", name: "Olga" },
    "owner",
  );
  const nina = await personIn(
    deps,
    ada.workspaceId,
    { subject: "google-nina", email: "nina@acme.test", name: "Nina" },
    "owner",
  );
  await enterPresence(deps, ada, { roomId, streamId: "initial" });
  const instrumented = new WeakSet<pg.PoolClient>();
  let changed = false;
  deps.db.$client.on("acquire", (client) => {
    if (instrumented.has(client)) return;
    instrumented.add(client);
    const query = client.query;
    Object.defineProperty(client, "query", {
      value: (...args: unknown[]) => {
        const result = Reflect.apply(query, client, args);
        const command = args[0];
        if (
          !changed &&
          typeof command === "object" &&
          command !== null &&
          "text" in command &&
          typeof command.text === "string" &&
          command.text.includes('"workspace_member"')
        ) {
          changed = true;
          return Promise.resolve(result).then(async (rows) => {
            // A separate connection commits after the first role read and before the second.
            await testWorker().db.$client.query(
              "update workspace_member set role = 'member' where workspace_id = $1 and user_id in ($2, $3)",
              [ada.workspaceId, olga.auth.userId, nina.auth.userId],
            );
            return rows;
          });
        }
        return result;
      },
    });
  });
  const pages = await Promise.all([
    deps.roomReaders.readLive(deps, olga.auth, roomId),
    deps.roomReaders.readLive(deps, nina.auth, roomId),
  ]);
  expect(changed).toBe(true);
  expect(pages).toEqual([
    { state: { present: [ada.userId], typing: [] }, reading: true },
    { state: { present: [ada.userId], typing: [] }, reading: true },
  ]);
});
