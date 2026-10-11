import type { Deps } from "../deps.ts";
import type { Clock } from "../platform/clock.ts";
import { closeDb, createDb } from "../platform/db/create-db.ts";
import { createRedis } from "../platform/redis.ts";
import { type MemoryLogger, memoryLogger } from "./logger.ts";
import { testWorker } from "./worker.ts";

export type TestDeps = Deps & { logger: MemoryLogger };

const closers: Array<() => Promise<void>> = [];

/** Fecha o que os testes abriram; roda depois de cada teste pelo setup de integração. */
export async function closeTestResources(): Promise<void> {
  await Promise.all(closers.splice(0).map((close) => close()));
}

export function fixedClock(iso: string): Clock {
  return { now: () => new Date(iso) };
}

/** Dependências reais apontando para o Postgres e o Redis deste worker. */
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

// Porta 1 em localhost: ninguém escuta, a conexão é recusada na hora.
const NOWHERE = "127.0.0.1:1";

/** Um Postgres que não está no ar, para testar a dependência fora. */
export function unreachableDb(): Deps["db"] {
  const db = createDb({ url: `postgres://agora:agora@${NOWHERE}/agora_test_nowhere`, connectionTimeoutMs: 500 });
  closers.push(() => closeDb(db));
  return db;
}

/** Um Redis que não está no ar, para testar a dependência fora. */
export function unreachableRedis(): Deps["redis"] {
  const redis = createRedis({ url: `redis://${NOWHERE}` });
  closers.push(() => redis.close());
  return redis;
}
