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
    async close() {
      if (client.isOpen) client.destroy();
    },
  };
}
