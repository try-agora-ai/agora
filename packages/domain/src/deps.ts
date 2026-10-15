import type { Clock } from "./platform/clock.ts";
import type { Db } from "./platform/db/create-db.ts";
import type { Logger } from "./platform/logger.ts";
import type { Redis } from "./platform/redis.ts";
import type { IdentityProvider } from "./ports/identity-provider.ts";

/** Dependencies passed explicitly to every use case. Nothing arrives through a singleton. */
export type Deps = {
  db: Db;
  redis: Redis;
  clock: Clock;
  logger: Logger;
  identity: IdentityProvider;
};
