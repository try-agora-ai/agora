import { closeDb, createJsonLogger, errorFields, reconcileRoomAccess } from "@agora/domain";
import { recordMemberAccessChanges } from "@agora/telemetry";
import { ConfigError, loadConfig } from "./config.ts";
import { createDeps } from "./deps.ts";

// #304 (#3, E4): `bun run --filter @agora/api reconcile:room-access` suspends, in every workspace, the active members
// of a Room who lack access to a Collection it requires, the data epic 2 left (D14). Running it again suspends nobody.
const logger = createJsonLogger();

try {
  const deps = createDeps(loadConfig(), logger);
  try {
    const { suspended } = await reconcileRoomAccess(deps);
    recordMemberAccessChanges({ suspended, reinstated: 0 });
    await deps.db.execute("delete from room_member where status = 'suspended'");
    logger.info("room access reconciliation finished", { suspended });
  } catch (error) {
    logger.error("room access reconciliation failed", errorFields(error));
    process.exitCode = 1;
  } finally {
    await Promise.all([closeDb(deps.db), deps.redis.close(), deps.runLauncher.close()]);
  }
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  logger.error("room access reconciliation refused to run", { reason: error.message });
  process.exit(1);
}
