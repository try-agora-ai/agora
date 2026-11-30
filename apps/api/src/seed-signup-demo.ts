import { closeDb, createJsonLogger, errorFields } from "@agora/domain";
import { ConfigError, loadConfig } from "./config.ts";
import { createDeps } from "./deps.ts";
import { seedSignUpDemoData } from "./signup-demo-data.ts";

// #1413: the people of the open sign-up walkthrough, `bun run demo:seed:signup`: two newcomers without a
// workspace.
// Like `bun run demo:seed`, it needs DEV_SIGN_IN=true in development, and the build of the image leaves it out.
const logger = createJsonLogger();

try {
  const config = loadConfig();
  if (!config.devSignIn) throw new ConfigError("The demo data needs DEV_SIGN_IN=true and NODE_ENV=development");
  const deps = createDeps(config, logger);
  try {
    await seedSignUpDemoData(deps);
    logger.info("sign-up demo data in place");
  } catch (error) {
    logger.error("sign-up demo data failed", errorFields(error));
    process.exitCode = 1;
  } finally {
    await Promise.all([closeDb(deps.db), deps.redis.close(), deps.runLauncher.close()]);
  }
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  logger.error("sign-up demo data refused to run", { reason: error.message });
  process.exit(1);
}
