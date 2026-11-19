import { closeDb, createJsonLogger, errorFields } from "@agora/domain";
import { ConfigError, loadConfig } from "./config.ts";
import { createDeps } from "./deps.ts";
import { runWorkspaceFeaturesCommand } from "./workspace-features-command.ts";

// #1159 (ADR-0132): the operator's command for workspace features; what each subcommand does is in USAGE.
const logger = createJsonLogger();

try {
  const deps = createDeps(loadConfig(), logger);
  try {
    const { ok, output } = await runWorkspaceFeaturesCommand(deps, process.argv.slice(2));
    (ok ? process.stdout : process.stderr).write(output === "" ? "" : `${output}\n`);
    if (!ok) process.exitCode = 1;
  } catch (error) {
    logger.error("workspace features command failed", errorFields(error));
    process.exitCode = 1;
  } finally {
    await Promise.all([closeDb(deps.db), deps.redis.close(), deps.runLauncher.close()]);
  }
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  logger.error("workspace features command refused to run", { reason: error.message });
  process.exit(1);
}
