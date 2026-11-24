import {
  applyMigrations,
  ensureDatabase,
  type Logger,
  MigrationRefusedError,
  MissingDatabaseError,
} from "@agora/domain";
import { ConfigError, type Env, loadMigrateConfig } from "./config.ts";

/**
 * The migrations command, minus the process: returns the exit code. It creates a missing database only with
 * --create-database, which only `bun run dev` passes (#28): anywhere else a missing database is a mistyped URL, and
 * creating it would bring the API up healthy on an empty database.
 */
export async function runMigrations(logger: Logger, env?: Env, args?: readonly string[]): Promise<0 | 1> {
  try {
    const config = loadMigrateConfig(env, args);
    const created = config.createDatabase ? await ensureDatabase(config.databaseUrl) : false;
    const { applied, notices } = await applyMigrations({
      databaseUrl: config.databaseUrl,
      ...(config.migrationsDir === undefined ? {} : { migrationsDir: config.migrationsDir }),
    });
    // #1309: a data migration tells its counts by notice, ids only.
    logger.info("migrations applied", { databaseCreated: created, applied, notices });
    return 0;
  } catch (error) {
    if (error instanceof ConfigError || error instanceof MigrationRefusedError) {
      logger.error("migrations refused to run", { reason: error.message });
      return 1;
    }
    if (error instanceof MissingDatabaseError) {
      // Only the name: the URL may hold a password.
      logger.error("migrations refused to run", {
        reason: `${error.message}. Create it with CREATE DATABASE "${error.database}", or, on the development machine, run the migrations with --create-database.`,
      });
      return 1;
    }
    throw error;
  }
}
