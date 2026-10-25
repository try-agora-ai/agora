import { closeDb, createJsonLogger, errorFields } from "@agora/domain";
import { ConfigError, loadConfig } from "./config.ts";
import { createDeps } from "./deps.ts";
import { seedPermissionsDemoData } from "./permissions-demo-data.ts";

// #312: the data of the permissions walkthrough (#313), `bun run demo:seed:permissions`: the Library's, Bruno and the Room
// Julia runs with him, the Owner and Atlas.
// Like `bun run demo:seed`, it needs DEV_SIGN_IN=true in development, and the build of the image leaves it out.
const logger = createJsonLogger();

try {
  const config = loadConfig();
  if (!config.devSignIn) throw new ConfigError("The demo data needs DEV_SIGN_IN=true and NODE_ENV=development");
  const deps = createDeps(config, logger);
  try {
    await seedPermissionsDemoData(deps);
    logger.info("permissions demo data in place");
  } catch (error) {
    logger.error("permissions demo data failed", errorFields(error));
    process.exitCode = 1;
  } finally {
    await Promise.all([closeDb(deps.db), deps.redis.close(), deps.runLauncher.close()]);
  }
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  logger.error("permissions demo data refused to run", { reason: error.message });
  process.exit(1);
}
