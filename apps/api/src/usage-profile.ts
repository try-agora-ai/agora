import { closeDb, createJsonLogger, errorFields } from "@agora/domain";
import { ConfigError, loadConfig } from "./config.ts";
import { createDeps } from "./deps.ts";
import { runUsageProfileCommand } from "./usage-profile-command.ts";

// #1321 (ADR-0148): the operator's read of the typical Run of a workspace; what it prints is in USAGE.
const logger = createJsonLogger();

try {
  const deps = createDeps(loadConfig(), logger);
  try {
    const { ok, output } = await runUsageProfileCommand(deps, process.argv.slice(2));
    (ok ? process.stdout : process.stderr).write(`${output}\n`);
    if (!ok) process.exitCode = 1;
  } catch (error) {
    logger.error("usage profile command failed", errorFields(error));
    process.exitCode = 1;
  } finally {
    await Promise.all([closeDb(deps.db), deps.redis.close(), deps.runLauncher.close()]);
  }
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  logger.error("usage profile command refused to run", { reason: error.message });
  process.exit(1);
}
