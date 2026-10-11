import type { Deps } from "../deps.ts";
import type { Clock } from "../platform/clock.ts";
import { closeDb, createDb } from "../platform/db/create-db.ts";
import { createRedis } from "../platform/redis.ts";
import { type MemoryLogger, memoryLogger } from "./logger.ts";
import { testWorker } from "./worker.ts";

type TestDeps = Deps & { logger: MemoryLogger };

const closers: Array<() => Promise<void>> = [];

/** Closes what the tests opened; the integration setup runs it after each test. */
export async function closeTestResources(): Promise<void> {
  await Promise.all(closers.splice(0).map((close) => close()));
}

function fixedClock(iso: string): Clock {
  return { now: () => new Date(iso) };
}

/** Real dependencies pointing at this worker's Postgres and Redis. */
export function makeTestDeps(overrides: Partial<Deps> = {}): TestDeps {
  const worker = testWorker();
  const redis = overrides.redis ?? createRedis({ url: worker.redisUrl, keyPrefix: worker.redisPrefix });
  if (!overrides.redis) closers.push(() => redis.close());
  return {
    db: worker.db,
    clock: fixedClock("2026-01-01T00:00:00.000Z"),
    ...overrides,
    redis,
    logger: memoryLogger(),
  };
}

// Port 1 on localhost: nobody listens, the connection is refused right away.
const NOWHERE = "127.0.0.1:1";

/** A Postgres that is not up, to test the dependency being down. */
export function unreachableDb(): Deps["db"] {
  const db = createDb({ url: `postgres://agora:agora@${NOWHERE}/agora_test_nowhere`, connectionTimeoutMs: 500 });
  closers.push(() => closeDb(db));
  return db;
}

/** A Redis that is not up, to test the dependency being down. */
export function unreachableRedis(): Deps["redis"] {
  const redis = createRedis({ url: `redis://${NOWHERE}` });
  closers.push(() => redis.close());
  return redis;
}
