import { closeDb, createJsonLogger, errorFields, retireRoomCollections } from "@agora/domain";
import { ConfigError, loadConfig } from "./config.ts";
import { createDeps } from "./deps.ts";

// #758 (ADR-0082): `bun run library:retire-room-collections` removes, in every workspace, the Collections admins linked
// to Rooms before the knowledge moved to the agents. Running it again removes nothing.
const logger = createJsonLogger();

try {
  const deps = createDeps(loadConfig(), logger);
  try {
    const { removed } = await retireRoomCollections(deps);
    logger.info("room collections retirement finished", { removed });
  } catch (error) {
    logger.error("room collections retirement failed", errorFields(error));
    process.exitCode = 1;
  } finally {
    await Promise.all([closeDb(deps.db), deps.redis.close(), deps.runLauncher.close()]);
  }
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  logger.error("room collections retirement refused to run", { reason: error.message });
  process.exit(1);
}
