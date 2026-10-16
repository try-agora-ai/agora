import {
  createBetterAuthIdentity,
  createDb,
  createDevIdentity,
  createRedis,
  type Deps,
  errorFields,
  type Logger,
  systemClock,
} from "@agora/domain";
import type { loadConfig } from "./config.ts";

/** The dependencies of the running API, and of the commands that act as it (the sample data). */
export function createDeps(config: ReturnType<typeof loadConfig>, logger: Logger): Deps {
  const errorOptions = { fullErrorStack: config.fullErrorStack };
  const db = createDb({
    url: config.databaseUrl,
    onPoolError: (error) => logger.error("postgres pool error", errorFields(error, errorOptions)),
  });
  const redis = createRedis({
    url: config.redisUrl,
    onError: (error) => logger.warn("redis connection error", errorFields(error, errorOptions)),
  });
  const identityOptions = { db, redis, clock: systemClock, logger, ...config.auth };
  return {
    db,
    redis,
    clock: systemClock,
    logger,
    // The configuration turns devSignIn on only with NODE_ENV=development (#133).
    identity: config.devSignIn ? createDevIdentity(identityOptions) : createBetterAuthIdentity(identityOptions),
  };
}
