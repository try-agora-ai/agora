import type { Clock } from "./platform/clock.ts";
import type { Db } from "./platform/db/create-db.ts";
import type { Logger } from "./platform/logger.ts";
import type { Redis } from "./platform/redis.ts";

/** Dependências passadas de forma explícita a todo caso de uso. Nada chega por singleton. */
export type Deps = {
  db: Db;
  redis: Redis;
  clock: Clock;
  logger: Logger;
};
