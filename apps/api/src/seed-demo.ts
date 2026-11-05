import { closeDb, createJsonLogger, errorFields } from "@agora/domain";
import { ConfigError, loadConfig } from "./config.ts";
import { seedDemoData } from "./demo-data.ts";
import { createDeps } from "./deps.ts";

// #23: the demo data command of the walkthrough in docs/DEVELOPMENT.md, `bun run demo:seed`. Like `bun run db:seed`, it needs
// DEV_SIGN_IN=true in development, and the build of the image leaves it out.
const logger = createJsonLogger();

try {
  const config = loadConfig();
  if (!config.devSignIn) throw new ConfigError("The demo data needs DEV_SIGN_IN=true and NODE_ENV=development");
  const deps = createDeps(config, logger);
  try {
    await seedDemoData(deps);
    logger.info("demo data in place");
  } catch (error) {
    logger.error("demo data failed", errorFields(error));
    process.exitCode = 1;
  } finally {
    await Promise.all([closeDb(deps.db), deps.redis.close(), deps.runLauncher.close()]);
  }
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  logger.error("demo data refused to run", { reason: error.message });
  process.exit(1);
}
