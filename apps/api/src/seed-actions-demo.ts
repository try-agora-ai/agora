import { closeDb, createJsonLogger, errorFields } from "@agora/domain";
import { seedActionsDemoData } from "./actions-demo-data.ts";
import { ConfigError, loadConfig } from "./config.ts";
import { createDeps } from "./deps.ts";

const logger = createJsonLogger();

try {
  const config = loadConfig();
  if (!config.devSignIn) throw new ConfigError("The demo data needs DEV_SIGN_IN=true and NODE_ENV=development");
  const deps = createDeps(config, logger);
  try {
    await seedActionsDemoData(deps);
    logger.info("actions demo data in place");
  } catch (error) {
    logger.error("actions demo data failed", errorFields(error));
    process.exitCode = 1;
  } finally {
    await Promise.all([closeDb(deps.db), deps.redis.close(), deps.runLauncher.close()]);
  }
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  logger.error("actions demo data refused to run", { reason: error.message });
  process.exit(1);
}
