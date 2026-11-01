import { afterEach, expect, it } from "vitest";
import { makeTestDeps } from "../testing/deps.ts";
import { probeRedis } from "../testing/redis-probe.ts";
import { tcpProxy } from "../testing/tcp-proxy.ts";
import { testWorker } from "../testing/worker.ts";
import { createRedis, createRedisClient } from "./redis.ts";

// ADR-0017: the server is Valkey and the client is still `@redis/client`, which does not promise to work with it.
// These tests run what the product is about to use against the real server, through our connection options.

type Client = ReturnType<typeof createRedisClient>;

const opened: Client[] = [];

afterEach(() => {
  for (const client of opened.splice(0)) {
    if (client.isOpen) client.destroy();
  }
});

async function connect(url = testWorker().redisUrl): Promise<Client> {
  const client = createRedisClient(url);
  // Without a listener, the connection error of the reconnection test would crash the worker.
  client.on("error", () => undefined);
  opened.push(client);
  await client.connect();
  return client;
}

const name = (suffix: string): string => `${testWorker().redisPrefix}${suffix}`;

/** `INFO` answers one `field:value` per line, with `# Section` headers in between. */
function parseInfo(info: string): Record<string, string> {
  const fields = info
    .split("\r\n")
    .filter((line) => line.includes(":"))
    .map((line) => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 1)]);
  return Object.fromEntries(fields);
}

async function subscriberCount(client: Client, channel: string): Promise<number | undefined> {
  const counts = await client.pubSubNumSub(channel);
  return counts[channel];
}

// fails if: the tests run against a Redis (or an old Valkey) while CI, compose and production run Valkey 9.1
it("the test server is Valkey 9.1 or newer, or the Redis that a cloud session declared as its stand-in", async () => {
  const client = await connect();

  const server = parseInfo(await client.info("server"));
  const found = `found server_name=${server.server_name ?? "(none)"}, redis_version=${server.redis_version}`;

  // Not a skipped test: a cloud session that could not start Valkey declares it (docs/cloud.md), and then the
  // declaration itself is what gets checked. CI refuses the declaration in tests/global-setup.ts.
  if (testWorker().redisIsCloudFallback) {
    expect(
      server.server_name,
      `AGORA_CLOUD_REDIS_FALLBACK=true says the tests run on the cloud image's Redis, but the server is Valkey (${found}). ` +
        "Remove the variable from .env, or run again: bash scripts/cloud/session-start.sh",
    ).not.toBe("valkey");
    return;
  }
  expect(
    server.server_name,
    `The tests must run against Valkey, not Redis (${found}). Point TEST_REDIS_URL at the "redis" service of ` +
      "compose.yaml, which runs valkey/valkey: bun run infra:up",
  ).toBe("valkey");
  const [major = 0, minor = 0] = (server.valkey_version ?? "").split(".").map(Number);
  expect(
    major > 9 || (major === 9 && minor >= 1),
    `The tests must run against Valkey 9.1 or newer; found valkey_version=${server.valkey_version}. ` +
      "Recreate the container from compose.yaml: bun run infra:down && bun run infra:up",
  ).toBe(true);
});

// fails if: the handshake of our connection sends a command the server refuses (such as CLIENT MAINT_NOTIFICATIONS)
it("opening a connection sends no command that the server answers with an error", async () => {
  const observer = await connect();
  const probe = await probeRedis(testWorker().redisUrl);
  try {
    const [client] = await Promise.all([
      connect(probe.url),
      expect(observer.sendCommand(["AGORA_UNKNOWN_COMMAND"])).rejects.toThrow("unknown command"),
    ]);
    await client.ping();

    // The declared stand-in is Redis 7.0, older than CLIENT SETINFO (7.2): it refuses the two library announcements.
    const refusedByTheServer = testWorker().redisIsCloudFallback ? 2 : 0;
    expect(
      probe.errors().length,
      "The handshake sent a command the server refused. Compare the connection options in platform/redis.ts with " +
        `what this server accepts. Replies from this connection: ${probe.errors().join("; ")}`,
    ).toBe(refusedByTheServer);
    client.destroy();
  } finally {
    await probe.close();
  }
});

// fails if: the interface the domain receives cannot reach the server, or loses the worker's prefix
it("the Redis handed to the domain answers ping and carries the worker's key prefix", async () => {
  const { redis } = makeTestDeps();

  await expect(redis.ping()).resolves.toBeUndefined();
  expect(redis.keyPrefix).toBe(testWorker().redisPrefix);
});

// fails if: a closed connection still looks usable, so a caller would wait on it instead of failing
it("ping fails after close", async () => {
  const { redis } = makeTestDeps();
  await redis.ping();

  await redis.close();

  await expect(redis.ping()).rejects.toThrow("Redis is not connected");
});

// fails if: a key written with an expiry stays forever, so presence would never go away on its own
it("a key written with an expiry carries that time to live and is gone once it passes", async () => {
  const client = await connect();

  await client.set(name("presence:long"), "online", { EX: 60 });
  await client.set(name("presence:short"), "online", { PX: 20 });

  const timeToLive = await client.ttl(name("presence:long"));
  expect(timeToLive).toBeGreaterThan(50);
  expect(timeToLive).toBeLessThanOrEqual(60);
  await expect.poll(() => client.get(name("presence:short"))).toBeNull();
  expect(await client.get(name("presence:long"))).toBe("online");
});

// fails if: increments from different connections get lost, or the counter's expiry is not kept
it("50 simultaneous increments from two connections count to 50, and the counter keeps its expiry", async () => {
  const [first, second] = await Promise.all([connect(), connect()]);
  const counter = name("counter");

  const increments = Array.from({ length: 50 }, (_, index) => (index % 2 === 0 ? first : second).incr(counter));
  const values = await Promise.all(increments);
  await first.expire(counter, 60);

  expect(values.toSorted((a, b) => a - b)).toEqual(Array.from({ length: 50 }, (_, index) => index + 1));
  expect(await second.get(counter)).toBe("50");
  expect(await second.ttl(counter)).toBeGreaterThan(50);
});

// fails if: a message published by one connection does not reach the subscriber of that channel, or reaches another channel
it("a subscriber receives what another connection publishes on its channel, and nothing from other channels", async () => {
  const [subscriber, publisher] = await Promise.all([connect(), connect()]);
  const received: string[] = [];
  await subscriber.subscribe(name("room:1"), (message) => received.push(message));

  await publisher.publish(name("room:2"), '{"roomId":"room_2","seq":9}');
  const deliveredTo = await publisher.publish(name("room:1"), '{"roomId":"room_1","seq":1}');

  expect(deliveredTo).toBe(1);
  await expect.poll(() => received).toEqual(['{"roomId":"room_1","seq":1}']);
});

// fails if: the killed connection is not replaced, or the client stops receiving events after reconnecting
it("a subscriber whose connection is killed reconnects, subscribes again and receives the next message", async () => {
  const [subscriber, publisher] = await Promise.all([connect(), connect()]);
  const channel = name("room:1");
  const received: string[] = [];
  const firstConnectionId = await subscriber.clientId();
  await subscriber.subscribe(channel, (message) => received.push(message));
  await publisher.publish(channel, "before the drop");
  await expect.poll(() => received).toEqual(["before the drop"]);

  await publisher.clientKill({ filter: "ID", id: firstConnectionId });
  // A new connection id proves the drop even if resubscription has already finished.
  await expect
    .poll(() => subscriber.clientId(), {
      timeout: 2_000,
      message: "The subscriber did not reconnect after its connection was killed",
    })
    .not.toBe(firstConnectionId);
  // The barrier: the server itself says the channel has its subscriber back.
  await expect
    .poll(() => subscriberCount(publisher, channel), {
      timeout: 2_000,
      message: "The reconnected subscriber did not subscribe again",
    })
    .toBe(1);
  await publisher.publish(channel, "after the drop");

  await expect.poll(() => received).toEqual(["before the drop", "after the drop"]);
});

// fails if: hits are lost under concurrency, the key misses the worker's prefix, or the window never closes
it("countInWindow counts simultaneous hits under the prefix and starts over once the window closes", async () => {
  const { redis } = makeTestDeps();
  const observer = await connect();

  const counts = await Promise.all(Array.from({ length: 20 }, () => redis.countInWindow("limit:login", 1)));

  expect(counts.map((hit) => hit.count).toSorted((a, b) => a - b)).toEqual(
    Array.from({ length: 20 }, (_, index) => index + 1),
  );
  expect(counts.every((hit) => hit.secondsLeft >= 0 && hit.secondsLeft <= 1)).toBe(true);
  expect(await observer.get(name("limit:login"))).toBe("20");
  await expect.poll(() => observer.exists(name("limit:login")), { timeout: 3_000 }).toBe(0);
  expect((await redis.countInWindow("limit:login", 1)).count).toBe(1);
});

// fails if: our subscription misses messages, leaks between channels, opens a connection per listener, or keeps a
// channel subscribed after its last listener left
it("subscribe shares one connection, delivers under the prefix to every listener, and leaving releases the channel", async () => {
  const { redis } = makeTestDeps();
  const observer = await connect();
  const first: string[] = [];
  const second: string[] = [];
  const leaveFirst = await redis.subscribe("room:1", (message) => first.push(message));
  const leaveSecond = await redis.subscribe("room:1", (message) => second.push(message));

  await redis.publish("room:2", "another Room");
  await redis.publish("room:1", "hello");

  await expect.poll(() => [first, second]).toEqual([["hello"], ["hello"]]);
  expect(await subscriberCount(observer, name("room:1"))).toBe(1);
  await leaveFirst();
  await redis.publish("room:1", "again");
  await expect.poll(() => second).toEqual(["hello", "again"]);
  expect(first).toEqual(["hello"]);
  await leaveSecond();
  expect(await subscriberCount(observer, name("room:1"))).toBe(0);
});

/** How `promise` settled within `ms`, or "pending": a hang shows as a failed assertion instead of a test timeout. */
async function settledWithin(promise: Promise<unknown>, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pending = new Promise<{ status: "pending" }>((resolve) => {
    timer = setTimeout(() => resolve({ status: "pending" }), ms);
  });
  const settled = promise.then(
    () => ({ status: "fulfilled" }),
    (error: unknown) => ({ status: "rejected", message: error instanceof Error ? error.message : String(error) }),
  );
  const outcome = await Promise.race([settled, pending]);
  clearTimeout(timer);
  return outcome;
}

// fails if: subscribing while Redis is down keeps reconnecting forever, so the caller (opening /realtime) waits
// instead of getting the error, and close waits with it
it("subscribing with Redis down fails with the connection error instead of waiting, and close returns", async () => {
  // Port 1 on localhost: nobody listens, the connection is refused right away.
  const redis = createRedis({ url: "redis://127.0.0.1:1" });

  const subscribed = await settledWithin(
    redis.subscribe("room:1", () => undefined),
    1_000,
  );
  const closed = await settledWithin(redis.close(), 1_000);

  expect(subscribed).toEqual({ status: "rejected", message: expect.stringContaining("ECONNREFUSED") });
  expect(closed).toEqual({ status: "fulfilled" });
});

// fails if: leaving a channel while the connection is down keeps it on the client, which subscribes to it again when
// it reconnects, with nobody listening (an orphan subscription on the server)
it("leaving a channel while the connection is down does not subscribe to it again once the connection is back", async () => {
  const proxy = await tcpProxy(testWorker().redisUrl);
  const drops: string[] = [];
  const redis = createRedis({
    url: proxy.url,
    keyPrefix: testWorker().redisPrefix,
    onError: (error) => drops.push(error.message),
  });
  const observer = await connect();
  try {
    await redis.ping();
    const leave = await redis.subscribe("room:1", () => undefined);
    await redis.subscribe("room:2", () => undefined);
    expect(await subscriberCount(observer, name("room:1"))).toBe(1);

    await proxy.cut();
    // The barrier: both connections of `redis`, the commands one and the subscriber, saw the drop.
    await expect.poll(() => drops.filter((message) => message.includes("closed unexpectedly")).length).toBe(2);
    await leave();
    await proxy.resume();

    // The barrier: the channel still followed is back, so the subscriber reconnected and subscribed again.
    await expect.poll(() => subscriberCount(observer, name("room:2")), { timeout: 5_000 }).toBe(1);
    await expect.poll(() => subscriberCount(observer, name("room:1"))).toBe(0);
  } finally {
    await redis.close();
    await proxy.close();
  }
});

/** The class the client library built for `client`: it returns an object whose prototype is an instance of it. */
const classOf = (client: Client): unknown => Object.getPrototypeOf(Object.getPrototypeOf(client)).constructor;

// fails if: a connection that does not reconnect has other options than one that does. The library keeps one client
// class, for the last options it saw, and builds another, attaching every command, about 20 ms of CPU, whenever they
// change; every integration test opens one of each, and paid it twice (#335)
it("a connection that does not reconnect is built from the same client class as one that does", () => {
  const url = testWorker().redisUrl;

  const reconnecting = classOf(createRedisClient(url));
  const notReconnecting = classOf(createRedisClient(url, { reconnect: false }));

  expect(notReconnecting).toBe(reconnecting);
});

// fails if: the connection of the test cleanup retries while Redis is down, and the cleanup waits instead of failing
it("a connection that does not reconnect fails with the connection error when Redis is down", async () => {
  const client = createRedisClient("redis://127.0.0.1:1", { reconnect: false });
  client.on("error", () => undefined);
  opened.push(client);

  const connected = await settledWithin(client.connect(), 1_000);

  expect(connected).toEqual({ status: "rejected", message: expect.stringContaining("ECONNREFUSED") });
  expect(client.isOpen).toBe(false);
});

type Domain = ReturnType<typeof makeTestDeps>["redis"];

// A process uses Valkey as soon as it starts: the Run Worker may take a task, and the API a request, before the first
// connection is ready. Each command, on a connection just created and never pinged.
const firstCommands: Array<[string, (redis: Domain) => Promise<unknown>]> = [
  ["countInWindow", (redis) => redis.countInWindow("early:window", 60)],
  ["putExpiring", (redis) => redis.putExpiring("early:put", "v", 30)],
  ["take", (redis) => redis.take("early:take")],
  ["replaceExpiring", (redis) => redis.replaceExpiring("early:replace", "v", 30)],
  ["addToExpiringSet", (redis) => redis.addToExpiringSet("early:set", "m", 1_000, 60_000)],
  [
    "renewInExpiringSet",
    (redis) => redis.renewInExpiringSet("early:set", "m", { nowMs: 0, expiresAtMs: 1_000, keyTtlMs: 60_000 }),
  ],
  ["removeFromExpiringSet", (redis) => redis.removeFromExpiringSet("early:set", "m")],
  ["readExpiringSets", (redis) => redis.readExpiringSets(["early:set"], 0)],
  ["publish", (redis) => redis.publish("early:channel", "hello")],
];

// fails if: a command sent before the first connection is ready fails as "The client is offline" instead of waiting for
// that first attempt, as ping does
it.each(firstCommands)("%s right after the connection is created waits for it instead of failing", async (_, send) => {
  const { redis } = makeTestDeps();

  await expect(send(redis)).resolves.not.toThrow();
});

// #709 (d): a draft and its rewrite pass between the API and the Run Worker by Valkey, never by Temporal's history.
// fails if: a value put misses the prefix or its expiry, is read twice, or survives its time to live
it("a value put with an expiry is taken once, under the prefix, and is gone once its time passes", async () => {
  const { redis } = makeTestDeps();
  const observer = await connect();

  await redis.putExpiring("draft:once", "the draft", 30);
  await redis.putExpiring("draft:brief", "brief", 1);

  const ttl = await observer.ttl(name("draft:once"));
  expect(ttl > 0 && ttl <= 30).toBe(true);
  expect(await redis.take("draft:once")).toBe("the draft");
  expect(await redis.take("draft:once")).toBeNull();
  expect(await observer.exists(name("draft:once"))).toBe(0);
  await expect.poll(() => observer.exists(name("draft:brief")), { timeout: 3_000 }).toBe(0);
  expect(await redis.take("draft:brief")).toBeNull();
});

// #709 (d), ADR-0084: the Run Worker writes a rewrite over the API's mark, only while the API waits for it.
// fails if: a value replaces a key that is gone, or does not replace one that is there, with its prefix and expiry
it("a value replaces a key only while it is there, keeping an expiry", async () => {
  const { redis } = makeTestDeps();
  const observer = await connect();
  await redis.putExpiring("mark:there", "", 30);

  await redis.replaceExpiring("mark:there", "the rewrite", 20);
  await redis.replaceExpiring("mark:gone", "the rewrite", 20);

  const ttl = await observer.ttl(name("mark:there"));
  expect(ttl > 0 && ttl <= 20).toBe(true);
  expect(await redis.take("mark:there")).toBe("the rewrite");
  expect(await observer.exists(name("mark:gone"))).toBe(0);
});
