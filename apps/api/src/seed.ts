import { closeDb, createJsonLogger, errorFields } from "@agora/domain";
import { ConfigError, loadConfig } from "./config.ts";
import { createDeps } from "./deps.ts";
import { seedSampleData } from "./sample-data.ts";

// Sample data command for a local machine: `bun run db:seed`, which `bun run dev` runs with DEV_SIGN_IN=true. The
// build of the image leaves it out.
const logger = createJsonLogger();

try {
  const config = loadConfig();
  if (!config.devSignIn) throw new ConfigError("The sample data needs DEV_SIGN_IN=true and NODE_ENV=development");
  const deps = createDeps(config, logger);
  try {
    const { seeded } = await seedSampleData(deps);
    logger.info(seeded ? "sample data written" : "sample data already present");
  } catch (error) {
    logger.error("sample data failed", errorFields(error));
    process.exitCode = 1;
  } finally {
    await Promise.all([closeDb(deps.db), deps.redis.close()]);
  }
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  logger.error("sample data refused to run", { reason: error.message });
  process.exit(1);
}
