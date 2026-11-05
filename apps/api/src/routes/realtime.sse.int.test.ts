import {
  fromPublicId,
  MeResponse,
  Problem,
  RealtimeReady,
  RealtimeRoomEnded,
  RealtimeRoomEvent,
} from "@agora/contracts";
import { closeTestResources, joinRoom, leaveRoom, makeTestDeps, unreachableRedis } from "@agora/domain/testing";
import { expect, it, vi } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";
import { openSse } from "../testing/read-sse.ts";
import { acmeRoom, beaIn, carl, newRoom, post, seqsAndTexts, stream } from "../testing/realtime-scenario.ts";

// fails if: an exception opening a later Room retains the listeners of an earlier Room
it("a later Room subscription failure releases earlier subscriptions before answering 500", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, room } = await acmeRoom(app, deps);
  const other = await newRoom(app, session, "Hiring");
  const subscribe = deps.redis.subscribe.bind(deps.redis);
  const active = new Set<() => Promise<void>>();
  let listenersBeforeFailure = 0;
  deps.redis.subscribe = async (channel, listener) => {
    if (channel === `room:${fromPublicId("room", other.id)}`) {
      listenersBeforeFailure = active.size;
      throw new TypeError("Subscription unavailable");
    }
    const stop = await subscribe(channel, listener);
    active.add(stop);
    return async () => {
      await stop();
      active.delete(stop);
    };
  };
  try {
    const res = await stream(app, session, `room=${room.id}&room=${other.id}`);

    expect((await expectJson(res, 500, Problem)).code).toBe("internal_error");
    expect(listenersBeforeFailure).toBe(2);
    expect(active.size).toBe(0);
    expect(deps.logger.lines).toContainEqual(
      expect.objectContaining({ level: "error", msg: "unhandled error", errorName: "TypeError" }),
    );
    expect(deps.logger.lines.filter((line) => line.msg === "realtime stream opened")).toEqual([]);
  } finally {
    await Promise.all([...active].map((stop) => stop()));
  }
});

// fails if: a refusal leaves acquired listeners, or one failed stop prevents the remaining follows from stopping
it.each([
  { name: "a refusal", rejectOpening: false, failStop: false, status: 404, code: "not_found" },
  { name: "a refusal with a failed stop", rejectOpening: false, failStop: true, status: 404, code: "not_found" },
  { name: "an exception with a failed stop", rejectOpening: true, failStop: true, status: 500, code: "internal_error" },
])(
  "$name releases every acquired subscription and preserves the opening response",
  async ({ rejectOpening, failStop, status, code }) => {
    const deps = makeTestDeps();
    const app = createApp(deps);
    const { session, workspace, room } = await acmeRoom(app, deps);
    const second = await newRoom(app, session, "Hiring");
    const third = await newRoom(app, session, "Private");
    const member = await beaIn(deps, workspace.id, room.id, true);
    await joinRoom(deps, member, fromPublicId("room", second.id) ?? "");
    const subscribe = deps.redis.subscribe.bind(deps.redis);
    const active = new Set<() => Promise<void>>();
    let acquired = 0;
    deps.redis.subscribe = async (channel, listener) => {
      if (rejectOpening && channel === `room:${fromPublicId("room", third.id)}`) {
        throw new TypeError("Subscription unavailable");
      }
      const stop = await subscribe(channel, listener);
      active.add(stop);
      acquired += 1;
      return async () => {
        await stop();
        active.delete(stop);
        if (failStop && channel === `room:${fromPublicId("room", room.id)}`) {
          throw new RangeError("Unsubscribe unavailable");
        }
      };
    };
    try {
      const res = await stream(
        app,
        rejectOpening ? session : member,
        `room=${room.id}&room=${second.id}&room=${third.id}`,
      );

      expect((await expectJson(res, status, Problem)).code).toBe(code);
      expect(acquired).toBe(4);
      expect(active.size).toBe(0);
      expect(deps.logger.lines.filter((line) => line.msg === "realtime stream opened")).toEqual([]);
      expect(deps.logger.lines.filter((line) => line.msg === "realtime unsubscribe failed")).toEqual(
        failStop ? [expect.objectContaining({ level: "warn", errorName: "RangeError" })] : [],
      );
      expect(deps.logger.lines.filter((line) => line.msg === "unhandled error")).toEqual(
        rejectOpening ? [expect.objectContaining({ errorName: "TypeError" })] : [],
      );
    } finally {
      await Promise.all([...active].map((stop) => stop()));
    }
  },
);

// fails if: opening cleanup stops successful follows before delivery or fails to release them on client close
it("a successful multi-Room opening keeps its subscriptions until the client closes", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, room } = await acmeRoom(app, deps);
  const other = await newRoom(app, session, "Hiring");
  const subscribe = deps.redis.subscribe.bind(deps.redis);
  const active = new Set<() => Promise<void>>();
  deps.redis.subscribe = async (channel, listener) => {
    const stop = await subscribe(channel, listener);
    active.add(stop);
    return async () => {
      await stop();
      active.delete(stop);
    };
  };
  let sse: ReturnType<typeof openSse> | undefined;
  try {
    sse = openSse(await stream(app, session, `room=${room.id}&room=${other.id}`));
    expect((await sse.events(1))[0]?.event).toBe("ready");
    expect(active.size).toBe(6);
    await post(app, session, room.id, 1);
    expect(seqsAndTexts(await sse.events(1))).toEqual([[1, "message 1"]]);
    await post(app, session, other.id, 2);
    expect(seqsAndTexts(await sse.events(1))).toEqual([[1, "message 2"]]);
    await sse.close();
    await expect.poll(() => active.size).toBe(0);
    expect(deps.logger.lines.filter((line) => line.msg === "realtime unsubscribe failed")).toEqual([]);
  } finally {
    await sse?.close();
    await Promise.all([...active].map((stop) => stop()));
  }
});

// fails if: a snapshot that never resolves keeps the stream and its Room subscriptions alive forever
it("a stuck ready snapshot closes within its deadline and releases its subscriptions", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps, { realtime: { readyTimeoutMs: 50 } });
  const { session, room } = await acmeRoom(app, deps);
  const snapshotStarted = Promise.withResolvers<void>();
  const subscribe = deps.redis.subscribe.bind(deps.redis);
  const active = new Set<() => Promise<void>>();
  deps.redis.subscribe = async (channel, listener) => {
    const stop = await subscribe(channel, listener);
    active.add(stop);
    return async () => {
      await stop();
      active.delete(stop);
    };
  };
  deps.redis.readExpiringSets = () => {
    snapshotStarted.resolve();
    return Promise.withResolvers<never>().promise;
  };
  const sse = openSse(await stream(app, session, `room=${room.id}`));
  try {
    await snapshotStarted.promise;
    expect(active.size).toBe(2);
    expect(await sse.ended(500)).toBe(true);
    expect(active.size).toBe(0);
    expect(deps.logger.lines).toContainEqual(
      expect.objectContaining({ level: "error", msg: "realtime stream failed", errorName: "ReadyTimeoutError" }),
    );
    expect(deps.logger.lines.filter((line) => line.msg === "realtime stream opened")).toHaveLength(1);
    expect(deps.logger.lines.filter((line) => line.msg === "realtime stream closed")).toEqual([
      expect.objectContaining({ reason: "ready_timeout", durationMs: expect.any(Number) }),
    ]);
  } finally {
    await sse.close();
  }
});

// fails if: a client abort during the initial snapshot waits for the ready deadline before releasing subscriptions
it("a client abort releases a stuck initialization without waiting for its deadline", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, room } = await acmeRoom(app, deps);
  const snapshotStarted = Promise.withResolvers<void>();
  deps.redis.readExpiringSets = () => {
    snapshotStarted.resolve();
    return Promise.withResolvers<never>().promise;
  };
  const sse = openSse(await stream(app, session, `room=${room.id}`));
  try {
    await snapshotStarted.promise;
    await sse.close();
    await expect
      .poll(() => deps.logger.lines.filter((line) => line.msg === "room subscription ended"), { timeout: 500 })
      .toEqual([expect.objectContaining({ roomId: room.id, reason: "closed" })]);
    expect(deps.logger.lines.filter((line) => line.msg === "realtime stream opened")).toHaveLength(1);
    expect(deps.logger.lines.filter((line) => line.msg === "realtime stream closed")).toEqual([
      expect.objectContaining({ reason: "client", durationMs: expect.any(Number) }),
    ]);
  } finally {
    await sse.close();
  }
});

// fails if: a subscription error leaves the opened stream uncounted or logs a second close after client cancellation
it("a failed ready initialization logs exactly one stream closure with its error reason", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, room } = await acmeRoom(app, deps);
  const subscribe = deps.redis.subscribe.bind(deps.redis);
  deps.redis.subscribe = (channel, listener) => {
    if (channel.startsWith("person:")) throw new TypeError("Subscription unavailable");
    return subscribe(channel, listener);
  };
  const sse = openSse(await stream(app, session, `room=${room.id}`));
  try {
    expect(await sse.ended(500)).toBe(true);
    await sse.close();
    expect(deps.logger.lines.filter((line) => line.msg === "realtime stream opened")).toHaveLength(1);
    expect(deps.logger.lines.filter((line) => line.msg === "realtime stream closed")).toEqual([
      expect.objectContaining({ reason: "error", durationMs: expect.any(Number) }),
    ]);
    expect(deps.logger.lines).toContainEqual(
      expect.objectContaining({ level: "error", msg: "realtime stream failed", errorName: "TypeError" }),
    );
  } finally {
    await sse.close();
  }
});

// fails if: the ready deadline also cuts off a healthy stream or prevents later Room events from arriving
it("a healthy stream keeps delivering Room events after its ready deadline", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps, { realtime: { readyTimeoutMs: 50 } });
  const { session, room } = await acmeRoom(app, deps);
  // Only timeout scheduling is virtual: Postgres and Valkey still use real I/O and clocks.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let sse: ReturnType<typeof openSse> | undefined;
  try {
    sse = openSse(await stream(app, session, `room=${room.id}`));
    expect((await sse.events(1))[0]?.event).toBe("ready");
    await vi.advanceTimersByTimeAsync(51);
    await post(app, session, room.id, 1);
    await expect(sse.events(1)).resolves.toEqual([expect.objectContaining({ event: "room.event", id: "1" })]);
    expect(deps.logger.lines.filter((line) => line.msg === "realtime stream closed")).toEqual([]);
    expect(deps.logger.lines.filter((line) => line.msg === "realtime stream failed")).toEqual([]);
  } finally {
    await sse?.close();
    vi.useRealTimers();
  }
});

// fails if: either successful ready or client abort leaves the initialization deadline timer pending
it.each(["ready", "initializing"])("closing a stream while %s leaves no deadline timer", async (state) => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, room } = await acmeRoom(app, deps);
  const snapshotStarted = Promise.withResolvers<void>();
  if (state === "initializing") {
    deps.redis.readExpiringSets = () => {
      snapshotStarted.resolve();
      return Promise.withResolvers<never>().promise;
    };
  }
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let sse: ReturnType<typeof openSse> | undefined;
  try {
    sse = openSse(await stream(app, session, `room=${room.id}`));
    if (state === "ready") {
      await sse.events(1);
      expect(vi.getTimerCount()).toBe(1);
      // Delivery is a barrier for the initial follow reads before ending the real Postgres pool.
      await post(app, session, room.id, 1);
      await sse.events(1);
    } else {
      await snapshotStarted.promise;
    }
    await sse.close();
    await vi.waitFor(() => {
      expect(deps.logger.lines.filter((line) => line.msg === "room subscription ended")).toHaveLength(1);
    });
    // End the real drivers too: their idle-pool timers are not stream resources.
    await closeTestResources();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    await sse?.close();
    vi.useRealTimers();
  }
});

// fails if: a personal subscription that finishes after the deadline leaks, or initialization escapes the deadline
it.each([1, 2])("a late personal subscription %i is released after the ready deadline", async (held) => {
  const deps = makeTestDeps();
  const app = createApp(deps, { realtime: { readyTimeoutMs: 100 } });
  const { session, room } = await acmeRoom(app, deps);
  const subscribing = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const lateStopped = Promise.withResolvers<void>();
  const subscribe = deps.redis.subscribe.bind(deps.redis);
  const active = new Set<() => Promise<void>>();
  let personal = 0;
  deps.redis.subscribe = async (channel, listener) => {
    const stop = await subscribe(channel, listener);
    active.add(stop);
    const late = channel.startsWith("person:") && ++personal === held;
    if (late) {
      subscribing.resolve();
      await release.promise;
    }
    return async () => {
      await stop();
      active.delete(stop);
      if (late) lateStopped.resolve();
    };
  };
  const sse = openSse(await stream(app, session, `room=${room.id}`));
  try {
    await subscribing.promise;
    expect(active.size).toBe(held + 2);
    expect(await sse.ended(500)).toBe(true);
    expect(active.size).toBe(1);
    release.resolve();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stopped = await Promise.race([
      lateStopped.promise.then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), 500);
      }),
    ]);
    clearTimeout(timer);
    expect(stopped).toBe(true);
    expect(active.size).toBe(0);
  } finally {
    release.resolve();
    await sse.close();
  }
});

// fails if: the lifetime timer emits reconnect while the first ready snapshot is still being read
it("ready stays first when its snapshot takes longer than the stream lifetime", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps, { realtime: { maxStreamMs: 50 } });
  const { session, room } = await acmeRoom(app, deps);
  const snapshotStarted = Promise.withResolvers<void>();
  const releaseSnapshot = Promise.withResolvers<void>();
  const readExpiringSets = deps.redis.readExpiringSets.bind(deps.redis);
  let liveReads = 0;
  deps.redis.readExpiringSets = async (keys, nowMs) => {
    if (++liveReads === 1) {
      snapshotStarted.resolve();
      await releaseSnapshot.promise;
    }
    return readExpiringSets(keys, nowMs);
  };
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let sse: ReturnType<typeof openSse> | undefined;
  try {
    sse = openSse(await stream(app, session, `room=${room.id}`));
    await snapshotStarted.promise;
    await vi.advanceTimersByTimeAsync(80);
    releaseSnapshot.resolve();
    const [ready] = await sse.events(1);
    expect(ready?.event).toBe("ready");
    expect(RealtimeReady.parse(JSON.parse(ready?.data ?? ""))).toEqual({
      rooms: [{ roomId: room.id, lastSeq: 0 }],
      live: [{ roomId: room.id, present: [], typing: [] }],
    });
    await vi.advanceTimersByTimeAsync(50);
    expect(await sse.events(1)).toEqual([{ event: "reconnect", data: '{"reason":"lifetime"}' }]);
  } finally {
    releaseSnapshot.resolve();
    await sse?.close();
    vi.useRealTimers();
  }
});

// fails if: ready lets a client reconcile its list before the attention subscription can receive the next decision
it("ready waits for the person's attention subscription to be established", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, room } = await acmeRoom(app, deps);
  const subscribing = Promise.withResolvers<string>();
  const release = Promise.withResolvers<void>();
  const subscribe = deps.redis.subscribe.bind(deps.redis);
  let personSubscriptions = 0;
  // Hold only the second person subscription; all calls still reach the real Valkey.
  deps.redis.subscribe = async (channel, listener) => {
    if (channel.startsWith("person:") && ++personSubscriptions === 2) {
      subscribing.resolve(channel);
      await release.promise;
    }
    return subscribe(channel, listener);
  };
  const sse = openSse(await stream(app, session, `room=${room.id}`));
  try {
    const channel = await subscribing.promise;
    // The already subscribed mention listener supplies a frame barrier, with no timer or sleep.
    await deps.redis.publish(channel, JSON.stringify({ roomId: fromPublicId("room", room.id), seq: 1 }));
    expect((await sse.events(1))[0]?.event).toBe("room.mentioned");
    release.resolve();
    expect((await sse.events(1))[0]?.event).toBe("ready");
  } finally {
    release.resolve();
    await sse.close();
  }
});

// fails if: a proxy in front of the API (Cloudflare) may compress or buffer the stream and hold events back
it("the stream asks proxies not to transform or cache it", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, room } = await acmeRoom(app, deps);

  const res = await stream(app, session, `room=${room.id}`);
  expect(res.headers.get("cache-control")).toBe("no-cache, no-transform");
  await openSse(res).close();
});

// fails if: a reconnection with Last-Event-ID loses, repeats or reorders what was written while it was down
it("reconnecting with Last-Event-ID receives exactly the events written while disconnected, in order, then live ones", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, room } = await acmeRoom(app, deps);
  for (const n of [1, 2, 3]) await post(app, session, room.id, n);

  const first = await stream(app, session, `room=${room.id}`);
  expect(first.status).toBe(200);
  expect(first.headers.get("content-type")).toContain("text/event-stream");
  const sse = openSse(first);
  const [ready] = await sse.events(1);
  expect(ready).toEqual({
    event: "ready",
    data: JSON.stringify({
      rooms: [{ roomId: room.id, lastSeq: 3 }],
      live: [{ roomId: room.id, present: [], typing: [] }],
    }),
  });
  await post(app, session, room.id, 4);
  expect(seqsAndTexts(await sse.events(1))).toEqual([[4, "message 4"]]);
  await sse.close();

  for (const n of [5, 6, 7]) await post(app, session, room.id, n);
  const again = openSse(await stream(app, session, `room=${room.id}`, { "Last-Event-ID": "4" }));

  const [readyAgain, ...missed] = await again.events(4);
  expect(readyAgain).toEqual({
    event: "ready",
    data: JSON.stringify({
      rooms: [{ roomId: room.id, lastSeq: 7 }],
      live: [{ roomId: room.id, present: [], typing: [] }],
    }),
  });
  expect(seqsAndTexts(missed)).toEqual([
    [5, "message 5"],
    [6, "message 6"],
    [7, "message 7"],
  ]);
  await post(app, session, room.id, 8);
  expect(seqsAndTexts(await again.events(1))).toEqual([[8, "message 8"]]);
  await again.close();
});

// fails if: a long disconnection loses or repeats part of what was written meanwhile
it("a client that was away while 50 messages were written receives the 50, in order and once each", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, room } = await acmeRoom(app, deps);
  const me = await expectJson(await app.request("/me", { headers: session }), 200, MeResponse);
  // The log of 54 messages in one statement, as 54 posts would leave it (seq 1 to 54, last_seq 54). Written directly
  // because the 54 posts took this test past Vitest's limit under load (#195); what is under test is the replay, not
  // the writer. The message after the reconnection still goes through the API.
  await deps.db.$client.query(
    `with messages as (
       insert into room_event (id, workspace_id, room_id, seq, event_id, type, author_type, author_id, payload, created_at)
       select gen_random_uuid(), workspace_id, id, n, ('0199e5c2-7f3a-7b4c-8d5e-' || lpad(n::text, 12, '0'))::uuid,
         'message.posted', 'user', $2, jsonb_build_object('text', 'message ' || n), now()
       from room, generate_series(1, 54) as n where room.id = $1
     )
     update room set last_seq = 54 where id = $1`,
    [fromPublicId("room", room.id), fromPublicId("user", me.user.id)],
  );
  const sse = openSse(await stream(app, session, `room=${room.id}:4`));

  const [, ...missed] = await sse.events(51);
  expect(seqsAndTexts(missed)).toEqual(Array.from({ length: 50 }, (_, i) => [i + 5, `message ${i + 5}`]));
  await post(app, session, room.id, 55);
  expect(seqsAndTexts(await sse.events(1))).toEqual([[55, "message 55"]]);
  await sse.close();
});

// fails if: the stream sends old events when the client gave no position, instead of only the current seq
it("without Last-Event-ID or a last seen seq, the stream gives the current seq and sends no old event", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, room } = await acmeRoom(app, deps);
  for (const n of [1, 2]) await post(app, session, room.id, n);

  const sse = openSse(await stream(app, session, `room=${room.id}`));
  const [ready] = await sse.events(1);
  await post(app, session, room.id, 3);

  expect(JSON.parse(ready?.data ?? "")).toEqual({
    rooms: [{ roomId: room.id, lastSeq: 2 }],
    live: [{ roomId: room.id, present: [], typing: [] }],
  });
  expect(seqsAndTexts(await sse.events(1))).toEqual([[3, "message 3"]]);
  await sse.close();
});

// fails if: a message written through one instance does not reach a person connected to another one
it("a message written through one instance reaches a member connected to another instance", async () => {
  const deps = makeTestDeps();
  const first = createApp(deps);
  const { session: adaSession, workspace, room } = await acmeRoom(first, deps);
  const beaSession = await beaIn(deps, workspace.id, room.id, true);
  // Another process: its own Redis connections, the same Postgres and Redis server. Created after the sign-ins,
  // because each makeTestDeps installs its own fake of the login providers.
  const second = createApp(makeTestDeps());
  const sse = openSse(await stream(first, adaSession, `room=${room.id}`));
  await sse.events(1);

  await post(second, beaSession, room.id, 1);

  const [frame] = await sse.events(1);
  const delivered = RealtimeRoomEvent.parse(JSON.parse(frame?.data ?? ""));
  expect(delivered.roomId).toBe(room.id);
  expect("text" in delivered.event.payload ? delivered.event.payload.text : delivered.event.type).toBe("message 1");
  expect(fromPublicId("user", "id" in delivered.event.author ? delivered.event.author.id : "")).toBeDefined();
  await sse.close();
});

// fails if: a notice lost by Redis leaves a hole, or the next notice delivers only its own event
it("when the notice of an event is lost, the next event brings both, in order", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, room } = await acmeRoom(app, deps);
  // An instance whose Redis is down: it stores the event, and its notice is lost.
  const cutOff = createApp(makeTestDeps({ redis: unreachableRedis() }));
  const sse = openSse(await stream(app, session, `room=${room.id}`));
  await sse.events(1);

  await post(cutOff, session, room.id, 1);
  await post(app, session, room.id, 2);

  expect(seqsAndTexts(await sse.events(2))).toEqual([
    [1, "message 1"],
    [2, "message 2"],
  ]);
  await sse.close();
});

// fails if: one connection cannot follow several Rooms, or mixes up which Room an event belongs to
it("one connection follows several Rooms and says which Room each event is from", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, room } = await acmeRoom(app, deps);
  const other = await newRoom(app, session, "Hiring");
  await post(app, session, other.id, 1);

  const sse = openSse(await stream(app, session, `room=${room.id}&room=${other.id}:0`));
  const [ready, replayed] = await sse.events(2);
  await post(app, session, room.id, 2);
  const [live] = await sse.events(1);

  expect(JSON.parse(ready?.data ?? "")).toEqual({
    rooms: [
      { roomId: room.id, lastSeq: 0 },
      { roomId: other.id, lastSeq: 1 },
    ],
    live: [
      { roomId: room.id, present: [], typing: [] },
      { roomId: other.id, present: [], typing: [] },
    ],
  });
  expect(RealtimeRoomEvent.parse(JSON.parse(replayed?.data ?? "")).roomId).toBe(other.id);
  expect(RealtimeRoomEvent.parse(JSON.parse(live?.data ?? ""))).toMatchObject({
    roomId: room.id,
    event: { seq: 1, payload: { text: "message 2" } },
  });
  await sse.close();
});

// fails if: the stream opens without a session
it("a connection without a valid session is refused with 401, not a stream", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { room } = await acmeRoom(app, deps);

  const res = await app.request(`/realtime?room=${room.id}`, { headers: { cookie: "agora.session_token=forged" } });

  expect((await expectJson(res, 401, Problem)).code).toBe("unauthorized");
});

// fails if: a person follows a Room they are not an active member of, in their workspace or in another one
it.each([
  { name: "a person of the workspace who is not in the Room", who: "bea" },
  { name: "a person of another workspace", who: "carl" },
])("subscribing as $name is refused with 404 and the refusal is logged", async ({ who }) => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session: adaSession, workspace, room } = await acmeRoom(app, deps);
  const outsider =
    who === "bea"
      ? await beaIn(deps, workspace.id, room.id, false)
      : (await acmeRoom(app, deps, carl, "Globex")).session;
  await post(app, adaSession, room.id, 1);

  const res = await stream(app, outsider, `room=${room.id}:0`);

  expect((await expectJson(res, 404, Problem)).code).toBe("not_found");
  expect(deps.logger.lines).toContainEqual(
    expect.objectContaining({ msg: "room subscription refused", roomId: room.id, reason: "room_not_found" }),
  );
});

// fails if: one refused Room lets the others of the same connection through
it("a connection with one Room the person is not in is refused as a whole", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session: adaSession, workspace, room } = await acmeRoom(app, deps);
  const beaSession = await beaIn(deps, workspace.id, room.id, true);
  const adaOnly = await newRoom(app, adaSession, "Ada only");

  const res = await stream(app, beaSession, `room=${room.id}&room=${adaOnly.id}`);

  expect(res.status).toBe(404);
});

// fails if: a person removed from the Room keeps receiving its events until they disconnect
it("a member removed from the Room stops receiving its events at once, and the stream says so", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session: adaSession, workspace, room } = await acmeRoom(app, deps);
  const beaSession = await beaIn(deps, workspace.id, room.id, true);
  const sse = openSse(await stream(app, beaSession, `room=${room.id}`));
  await sse.events(1);
  await post(app, adaSession, room.id, 1);
  expect(seqsAndTexts(await sse.events(1))).toEqual([[1, "message 1"]]);

  await leaveRoom(deps, beaSession, fromPublicId("room", room.id) ?? "");
  await post(app, adaSession, room.id, 2);

  const [ended] = await sse.events(1);
  expect(ended?.event).toBe("room.ended");
  expect(RealtimeRoomEnded.parse(JSON.parse(ended?.data ?? ""))).toEqual({ roomId: room.id, reason: "not_a_member" });
  expect(await sse.ended()).toBe(true);
});

// fails if: "Remove from Room" leaves the person's stream open, so the removal or what follows still reaches them
it("a member removed by an admin through the API gets room.ended, and neither the removal nor the next message", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session: adaSession, workspace, room } = await acmeRoom(app, deps);
  const beaSession = await beaIn(deps, workspace.id, room.id, true);
  const sse = openSse(await stream(app, beaSession, `room=${room.id}`));
  await sse.events(1);
  const me = await expectJson(await app.request("/me", { headers: beaSession }), 200, MeResponse);

  const removed = await app.request(`/rooms/${room.id}/members/${me.user.id}`, {
    method: "DELETE",
    headers: { ...Object.fromEntries(adaSession), "content-type": "application/json" },
    body: JSON.stringify({ eventId: "0199e5c2-7f3a-7b4c-8d5e-0000000000aa" }),
  });
  expect(removed.status).toBe(201);
  await post(app, adaSession, room.id, 2);

  const [ended] = await sse.events(1);
  expect(ended?.event).toBe("room.ended");
  expect(await sse.ended()).toBe(true);
});

// fails if: an idle connection sends nothing, so a proxy closes it (ADR-0021)
it("an idle connection receives a comment line at every heartbeat", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps, { realtime: { heartbeatMs: 20 } });
  const { session, room } = await acmeRoom(app, deps);
  const sse = openSse(await stream(app, session, `room=${room.id}`));
  await sse.events(1);

  expect(await sse.frame()).toEqual({ comment: "ping" });
  expect(await sse.frame()).toEqual({ comment: "ping" });
  await sse.close();
});

// fails if: the server keeps a stream open past the proxy's limit, so the proxy cuts it instead (ADR-0021)
it("the server closes the stream after its lifetime, and the subscription is released", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps, { realtime: { maxStreamMs: 50 } });
  const { session, room } = await acmeRoom(app, deps);
  const sse = openSse(await stream(app, session, `room=${room.id}`));
  await sse.events(1);

  expect(await sse.events(1)).toEqual([{ event: "reconnect", data: '{"reason":"lifetime"}' }]);
  const ended = await sse.ended();
  await sse.close();
  expect(ended).toBe(true);
  await expect
    .poll(() => deps.logger.lines.filter((line) => line.msg === "room subscription ended"))
    .toEqual([expect.objectContaining({ roomId: room.id, reason: "closed" })]);
});

// fails if: a client that goes away leaves its subscription behind
it("closing the connection from the client releases the subscription", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, room } = await acmeRoom(app, deps);
  const sse = openSse(await stream(app, session, `room=${room.id}`));
  await sse.events(1);

  await sse.close();

  await expect
    .poll(() => deps.logger.lines.filter((line) => line.msg === "realtime stream closed"))
    .toEqual([expect.objectContaining({ reason: "client" })]);
  expect(deps.logger.lines).toContainEqual(
    expect.objectContaining({ msg: "room subscription ended", roomId: room.id, reason: "closed" }),
  );
});

// fails if: a malformed subscription opens a stream instead of saying what is wrong
it.each([
  { name: "no Room", query: "" },
  {
    name: "the same Room twice",
    query: "room=room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1&room=room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1",
  },
  { name: "a position that is not a number", query: "room=room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1:abc" },
])("a subscription with $name is refused with 400", async ({ query }) => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session } = await acmeRoom(app, deps);

  const res = await stream(app, session, query);

  expect((await expectJson(res, 400, Problem)).code).toBe("validation_failed");
});

// fails if: with Redis down, opening the stream waits for the subscription forever instead of answering 500
it("opening the stream while Redis is down answers 500 instead of waiting", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, room } = await acmeRoom(app, deps);
  const cutOff = createApp(makeTestDeps({ redis: unreachableRedis() }));

  let timer: ReturnType<typeof setTimeout> | undefined;
  const stillWaiting = new Promise<"still waiting">((resolve) => {
    timer = setTimeout(() => resolve("still waiting"), 1_000);
  });
  const res = await Promise.race([stream(cutOff, session, `room=${room.id}`), stillWaiting]);
  clearTimeout(timer);

  expect(res).toBeInstanceOf(Response);
  if (res === "still waiting") return;
  expect((await expectJson(res, 500, Problem)).code).toBe("internal_error");
});

// fails if: the lifetime cut has no ephemeral warning or reason in the log
it("lifetime rotation warns without an id and logs its reason", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps, { realtime: { maxStreamMs: 50 } });
  const { session, room } = await acmeRoom(app, deps);
  const res = await stream(app, session, `room=${room.id}`);
  const body = await res.text();
  expect(body).toContain('event: reconnect\ndata: {"reason":"lifetime"}\n\n');
  expect(body).not.toContain("id:");
  expect(deps.logger.lines).toContainEqual(
    expect.objectContaining({ msg: "realtime stream rotating", reason: "lifetime" }),
  );
});
