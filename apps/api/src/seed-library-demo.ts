import { closeDb, createJsonLogger, errorFields } from "@agora/domain";
import { ConfigError, loadConfig } from "./config.ts";
import { createDeps } from "./deps.ts";
import { seedLibraryDemoData } from "./library-demo-data.ts";

// #261: the data of the Library's walkthrough (#262), `bun run demo:seed:library`: the demo data and Julia's Room.
// Like `bun run demo:seed`, it needs DEV_SIGN_IN=true in development, and the build of the image leaves it out.
const logger = createJsonLogger();

try {
  const config = loadConfig();
  if (!config.devSignIn) throw new ConfigError("The demo data needs DEV_SIGN_IN=true and NODE_ENV=development");
  const deps = createDeps(config, logger);
  try {
    await seedLibraryDemoData(deps);
    logger.info("library demo data in place");
  } catch (error) {
    logger.error("library demo data failed", errorFields(error));
    process.exitCode = 1;
  } finally {
    await Promise.all([closeDb(deps.db), deps.redis.close(), deps.runLauncher.close()]);
  }
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  logger.error("library demo data refused to run", { reason: error.message });
  process.exit(1);
}
