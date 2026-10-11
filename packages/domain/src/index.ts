// API pública do pacote. Os apps importam daqui, nunca de arquivos internos.
export type { Deps } from "./deps.ts";
export { type Greeting, greet } from "./modules/example/index.ts";
export { checkHealth, type HealthReport } from "./modules/health/index.ts";
export { type Clock, systemClock } from "./platform/clock.ts";
export { closeDb, createDb, type Db } from "./platform/db/create-db.ts";
export {
  type ApplyMigrationsOptions,
  applyMigrations,
  defaultMigrationsDir,
  ensureDatabase,
} from "./platform/db/migrate.ts";
export { createJsonLogger, errorFields, type Logger, type LogLevel } from "./platform/logger.ts";
export { createRedis, type Redis } from "./platform/redis.ts";
