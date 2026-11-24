import { createClient } from "@redis/client";

/** Our own interface to Redis. Only this file imports the third-party client. */
export type Redis = {
  /** Prefix for keys and Pub/Sub channels (a Pub/Sub channel ignores the database number). */
  readonly keyPrefix: string;
  ping(): Promise<void>;
  /**
   * Counts one hit on `key` in a fixed window that opens with the first hit and lasts `windowSeconds`.
   * Returns the hits so far in the window and the seconds until it closes.
   */
  countInWindow(key: string, windowSeconds: number): Promise<{ count: number; secondsLeft: number }>;
  /** #709 (d): puts `value` at `key`, replacing any, for `seconds`. */
  putExpiring(key: string, value: string, seconds: number): Promise<void>;
  /** Reads without consuming, so retried activities can read the same private reply. */
  get(key: string): Promise<string | null>;
  /** Deletes only keys within the caller-provided, scoped prefix. */
  deleteByPrefix(prefix: string): Promise<void>;
  /** #709 (d): reads the value at `key` and deletes it in one command: a second take finds nothing. */
  take(key: string): Promise<string | null>;
  /** #709 (d): puts `value` at `key` for `seconds`, only while `key` is there; nothing when it is gone. */
  replaceExpiring(key: string, value: string, seconds: number): Promise<void>;
  /**
   * Puts `member` in the set at `key`, valid until `expiresAtMs`, and keeps the key `keyTtlMs` more. Returns whether
   * the member was not there yet. The expiry of each member is a time of `deps.clock`, read by `readExpiringSets`; the
   * key's own expiry only cleans up a set nobody writes to anymore.
   */
  addToExpiringSet(key: string, member: string, expiresAtMs: number, keyTtlMs: number): Promise<boolean>;
  /**
   * Moves the expiry of `member` to `expiresAtMs` only when it is in the set at `key` and still valid at `nowMs`, and
   * keeps the key `keyTtlMs` more. Never adds: returns `false` when the member is missing or expired (and drops it).
   */
  renewInExpiringSet(
    key: string,
    member: string,
    times: { nowMs: number; expiresAtMs: number; keyTtlMs: number },
  ): Promise<boolean>;
  /** Takes `member` out of the set at `key`. */
  removeFromExpiringSet(key: string, member: string): Promise<void>;
  /** Reads the sets in key order in one command; only members valid at `nowMs`, dropping expired ones. */
  readExpiringSets(keys: string[], nowMs: number): Promise<string[][]>;
  /** Publishes on a Pub/Sub channel (under the prefix). Delivered at most once: a subscriber may miss it. */
  publish(channel: string, message: string): Promise<void>;
  /**
   * Calls `listener` with each message published on `channel` until the returned function is called. Every
   * subscription of the process shares one connection; after a drop it reconnects and subscribes again.
   */
  subscribe(channel: string, listener: (message: string) => void): Promise<() => Promise<void>>;
  close(): Promise<void>;
};

export type CreateRedisOptions = {
  url: string;
  keyPrefix?: string;
  onError?: (error: Error) => void;
};

/**
 * The third-party client with the options every connection of ours uses, including test cleanup.
 * Internal to the package: the domain only receives the Redis interface.
 */
export function createRedisClient(url: string, options: { reconnect?: boolean } = {}) {
  return createClient({
    url,
    disableOfflineQueue: true,
    // ADR-0017: Valkey has no CLIENT MAINT_NOTIFICATIONS (a Redis Enterprise feature), so the handshake does not send it.
    maintNotifications: "disabled",
    socket: {
      // #335: a function in both cases, never `false` itself. The library keeps one client class, for the last options
      // it saw as JSON, which leaves functions out; options that differ rebuild it, about 20 ms of CPU each time.
      reconnectStrategy:
        options.reconnect === false ? () => false : (retries: number) => Math.min(100 * 2 ** retries, 2_000),
    },
  });
}

// One script, so a removal cannot fall between the check that the member is there and still valid and the renewal:
// a renewal never brings back a member that was removed or expired (ADR-0025). The score is the member's expiry,
// valid while greater than now, as `readExpiringSets` reads it.
const RENEW_IF_VALID = `
local score = redis.call("ZSCORE", KEYS[1], ARGV[1])
if not score or tonumber(score) <= tonumber(ARGV[2]) then
  redis.call("ZREM", KEYS[1], ARGV[1])
  return 0
end
redis.call("ZADD", KEYS[1], "XX", ARGV[3], ARGV[1])
redis.call("PEXPIRE", KEYS[1], ARGV[4])
return 1`;

// ADR-0025: one round trip reads the whole ephemeral state at the same instant of the caller's clock.
const READ_EXPIRING_SETS = `
local sets = {}
for i, key in ipairs(KEYS) do
  redis.call("ZREMRANGEBYSCORE", key, "-inf", ARGV[1])
  sets[i] = redis.call("ZRANGEBYSCORE", key, "(" .. ARGV[1], "+inf")
end
return sets`;

/**
 * Connects in the background and reconnects on its own. With Redis down, commands fail right away
 * instead of queueing, so that `GET /health` answers instead of waiting.
 */
export function createRedis(options: CreateRedisOptions): Redis {
  const client = createRedisClient(options.url);
  // Without a listener, a connection error crashes the process.
  client.on("error", (error: Error) => options.onError?.(error));
  // The first attempt ends in "ready" or in "error"; every command waits for it, so one sent as the process starts is
  // not refused as offline. Down, the attempt ends in its first error and the commands still fail right away.
  const firstAttempt = new Promise<void>((resolve) => {
    client.once("ready", () => resolve());
    client.once("error", () => resolve());
  });
  client.connect().catch((error: Error) => options.onError?.(error));
  const prefixed = (name: string) => `${options.keyPrefix ?? ""}${name}`;

  // ADR-0005: one subscriber connection per process, shared by every channel; one per client would exhaust Redis.
  let subscriber: Promise<ReturnType<typeof createRedisClient>> | undefined;
  const listeners = new Map<string, Set<(message: string) => void>>();
  // Channels whose last listener left while the subscriber was down: the client still holds them.
  const orphaned = new Set<string>();
  // Subscribing and unsubscribing a channel run one after the other, so the server's state follows `listeners`.
  let changes: Promise<unknown> = Promise.resolve();
  const inOrder = <T>(change: () => Promise<T>): Promise<T> => {
    const next = changes.then(change);
    changes = next.catch(() => undefined);
    return next;
  };
  const releaseOrphans = (connection: ReturnType<typeof createRedisClient>) =>
    inOrder(async () => {
      for (const name of orphaned) {
        // Subscribed again since: the channel is in use.
        if (!listeners.has(name)) await connection.unsubscribe(name);
        orphaned.delete(name);
      }
    });
  const connectSubscriber = () => {
    subscriber ??= (async () => {
      const connection = client.duplicate();
      connection.on("error", (error: Error) => options.onError?.(error));
      // Each reconnection subscribes again, before "ready", to every channel the client knew; here the ones left
      // while it was down are dropped on the server too.
      connection.on("ready", () => {
        releaseOrphans(connection).catch((error: Error) => options.onError?.(error));
      });
      // The first attempt ends in "ready" or in its first error. `connect()` alone would keep reconnecting without
      // settling, so whoever subscribes (opening /realtime) would wait instead of failing, and `close` with it. Once
      // connected, a drop reconnects on its own.
      const firstAttempt = new Promise<void>((resolve, reject) => {
        connection.once("ready", () => resolve());
        connection.once("error", reject);
      });
      connection.connect().catch(() => undefined);
      try {
        await firstAttempt;
      } catch (error) {
        connection.destroy();
        throw error;
      }
      return connection;
    })();
    subscriber.catch(() => {
      subscriber = undefined;
    });
    return subscriber;
  };

  return {
    keyPrefix: options.keyPrefix ?? "",
    async ping() {
      await firstAttempt;
      if (!client.isReady) throw new Error("Redis is not connected");
      await client.ping();
    },
    async countInWindow(key, windowSeconds) {
      // A MULTI waits for the connection by itself: it is not refused as offline.
      const name = `${options.keyPrefix ?? ""}${key}`;
      // SET NX EX opens the window with its expiry in one command; INCR keeps that expiry. An INCR followed by
      // EXPIRE would leave a key without expiry if the process stopped between the two, blocking it forever.
      const [, count, secondsLeft] = await client
        .multi()
        .set(name, "0", { condition: "NX", expiration: { type: "EX", value: windowSeconds } })
        .incr(name)
        .ttl(name)
        .exec();
      return { count: Number(count), secondsLeft: Math.max(Number(secondsLeft), 0) };
    },
    async putExpiring(key, value, seconds) {
      await firstAttempt;
      await client.set(prefixed(key), value, { expiration: { type: "EX", value: seconds } });
    },
    async get(key) {
      await firstAttempt;
      return client.get(prefixed(key));
    },
    async deleteByPrefix(prefix) {
      await firstAttempt;
      for await (const keys of client.scanIterator({ MATCH: `${prefixed(prefix)}*`, COUNT: 100 })) {
        if (keys.length > 0) await client.unlink(keys);
      }
    },
    async take(key) {
      await firstAttempt;
      return client.getDel(prefixed(key));
    },
    async replaceExpiring(key, value, seconds) {
      await firstAttempt;
      await client.set(prefixed(key), value, { condition: "XX", expiration: { type: "EX", value: seconds } });
    },
    async addToExpiringSet(key, member, expiresAtMs, keyTtlMs) {
      // A MULTI waits for the connection by itself: it is not refused as offline.
      const name = prefixed(key);
      // The key's expiry is set with the add, so a set never stays without expiry.
      const [added] = await client
        .multi()
        .zAdd(name, { score: expiresAtMs, value: member })
        .pExpire(name, keyTtlMs)
        .exec();
      return Number(added) > 0;
    },
    async renewInExpiringSet(key, member, { nowMs, expiresAtMs, keyTtlMs }) {
      await firstAttempt;
      const renewed = await client.eval(RENEW_IF_VALID, {
        keys: [prefixed(key)],
        arguments: [member, String(nowMs), String(expiresAtMs), String(keyTtlMs)],
      });
      return Number(renewed) > 0;
    },
    async removeFromExpiringSet(key, member) {
      await firstAttempt;
      await client.zRem(prefixed(key), member);
    },
    async readExpiringSets(keys, nowMs) {
      await firstAttempt;
      const sets = await client.eval(READ_EXPIRING_SETS, { keys: keys.map(prefixed), arguments: [String(nowMs)] });
      return Array.isArray(sets) ? sets.map((members) => (Array.isArray(members) ? members.map(String) : [])) : [];
    },
    async publish(channel, message) {
      await firstAttempt;
      await client.publish(prefixed(channel), message);
    },
    async subscribe(channel, listener) {
      const name = prefixed(channel);
      await inOrder(async () => {
        const current = listeners.get(name);
        if (current) {
          current.add(listener);
          return;
        }
        const connection = await connectSubscriber();
        const added = new Set([listener]);
        await connection.subscribe(name, (message) => {
          for (const each of added) each(message);
        });
        listeners.set(name, added);
      });
      return () =>
        inOrder(async () => {
          const current = listeners.get(name);
          if (!current?.delete(listener) || current.size > 0) return;
          listeners.delete(name);
          const connection = await subscriber;
          if (!connection) return;
          // Down, an UNSUBSCRIBE is lost with the socket and the client would subscribe again on reconnecting;
          // it is sent once the connection is back (`releaseOrphans`).
          if (!connection.isReady) {
            orphaned.add(name);
            return;
          }
          try {
            await connection.unsubscribe(name);
          } catch (error) {
            // The drop came while the command was on its way: the same as leaving while down.
            if (connection.isReady) throw error;
            orphaned.add(name);
          }
        });
    },
    async close() {
      const connection = await subscriber?.catch(() => undefined);
      if (connection?.isOpen) connection.destroy();
      // #1356: destroyed while its socket is still being created, the client finishes connecting afterwards and that
      // socket keeps the process alive; a short command closes before the first attempt ends, so it waits for it.
      await firstAttempt;
      if (client.isOpen) client.destroy();
    },
  };
}
