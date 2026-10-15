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
  /**
   * Puts `member` in the set at `key`, valid until `expiresAtMs`, and keeps the key `keyTtlMs` more. Returns whether
   * the member was not there yet. The expiry of each member is a time of `deps.clock`, read by `readExpiringSet`; the
   * key's own expiry only cleans up a set nobody writes to anymore. A member sealed by `removeFromExpiringSet` is not
   * put back, and the answer is `false`.
   */
  addToExpiringSet(key: string, member: string, expiresAtMs: number, keyTtlMs: number): Promise<boolean>;
  /** Takes `member` out of the set at `key`; with `sealMs`, it cannot be put back for that long. */
  removeFromExpiringSet(key: string, member: string, sealMs?: number): Promise<void>;
  /** The members of the set at `key` still valid at `nowMs`, in no set order; the expired ones are dropped. */
  readExpiringSet(key: string, nowMs: number): Promise<string[]>;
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
      reconnectStrategy: options.reconnect === false ? false : (retries) => Math.min(100 * 2 ** retries, 2_000),
    },
  });
}

const sealOf = (name: string, member: string) => `${name}:sealed:${member}`;

// One script, so the check of the seal and the add cannot be split by a removal that seals in between. The score is
// the member's expiry, and the key's expiry is set with it, so a set never stays without expiry.
const ADD_UNLESS_SEALED = `
if redis.call("EXISTS", KEYS[2]) == 1 then return 0 end
local added = redis.call("ZADD", KEYS[1], ARGV[1], ARGV[2])
redis.call("PEXPIRE", KEYS[1], ARGV[3])
return added`;

/**
 * Connects in the background and reconnects on its own. With Redis down, commands fail right away
 * instead of queueing, so that `GET /health` answers instead of waiting.
 */
export function createRedis(options: CreateRedisOptions): Redis {
  const client = createRedisClient(options.url);
  // Without a listener, a connection error crashes the process.
  client.on("error", (error: Error) => options.onError?.(error));
  // The first attempt ends in "ready" or in "error"; callers of `ping` wait for it.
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
    async addToExpiringSet(key, member, expiresAtMs, keyTtlMs) {
      const name = prefixed(key);
      const added = await client.eval(ADD_UNLESS_SEALED, {
        keys: [name, sealOf(name, member)],
        arguments: [String(expiresAtMs), member, String(keyTtlMs)],
      });
      return Number(added) > 0;
    },
    async removeFromExpiringSet(key, member, sealMs) {
      const name = prefixed(key);
      if (sealMs === undefined) {
        await client.zRem(name, member);
        return;
      }
      await client.multi().zRem(name, member).set(sealOf(name, member), "1", { PX: sealMs }).exec();
    },
    async readExpiringSet(key, nowMs) {
      const name = prefixed(key);
      const [, members] = await client
        .multi()
        .zRemRangeByScore(name, "-inf", nowMs)
        .zRangeByScore(name, `(${nowMs}`, "+inf")
        .exec();
      return Array.isArray(members) ? members.map(String) : [];
    },
    async publish(channel, message) {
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
      if (client.isOpen) client.destroy();
    },
  };
}
