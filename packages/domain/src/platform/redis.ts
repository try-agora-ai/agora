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
 * The third-party client with the options every connection of ours uses. Internal to `platform/`:
 * `createRedis` builds on it, and `redis.int.test.ts` uses it to exercise the server through the same options.
 */
export function createRedisClient(url: string) {
  return createClient({
    url,
    disableOfflineQueue: true,
    // ADR-0017: Valkey has no CLIENT MAINT_NOTIFICATIONS (a Redis Enterprise feature), so the handshake does not send it.
    maintNotifications: "disabled",
    socket: { reconnectStrategy: (retries) => Math.min(100 * 2 ** retries, 2_000) },
  });
}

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
  // Subscribing and unsubscribing a channel run one after the other, so the server's state follows `listeners`.
  let changes: Promise<unknown> = Promise.resolve();
  const inOrder = <T>(change: () => Promise<T>): Promise<T> => {
    const next = changes.then(change);
    changes = next.catch(() => undefined);
    return next;
  };
  const connectSubscriber = () => {
    subscriber ??= (async () => {
      const connection = client.duplicate();
      connection.on("error", (error: Error) => options.onError?.(error));
      await connection.connect();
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
          // While reconnecting, the client subscribes again to what it knew; the empty set of listeners drops it.
          if (connection?.isReady) await connection.unsubscribe(name);
        });
    },
    async close() {
      const connection = await subscriber?.catch(() => undefined);
      if (connection?.isOpen) connection.destroy();
      if (client.isOpen) client.destroy();
    },
  };
}
