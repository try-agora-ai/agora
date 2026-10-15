import { applyMigrations, createJsonLogger, ensureDatabase } from "@agora/domain";
import { ConfigError, loadMigrateConfig } from "./config.ts";

// Migrations command for the API database: `bun run db:migrate`, and `node dist/migrate.mjs` in the image.
const logger = createJsonLogger();

try {
  const config = loadMigrateConfig();
  const created = await ensureDatabase(config.databaseUrl);
  const { applied } = await applyMigrations({
    databaseUrl: config.databaseUrl,
    ...(config.migrationsDir === undefined ? {} : { migrationsDir: config.migrationsDir }),
  });
  logger.info("migrations applied", { databaseCreated: created, applied });
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  logger.error("migrations refused to run", { reason: error.message });
  process.exit(1);
}
