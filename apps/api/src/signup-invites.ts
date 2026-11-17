import { closeDb, createJsonLogger, errorFields } from "@agora/domain";
import { ConfigError, loadConfig } from "./config.ts";
import { createDeps } from "./deps.ts";
import { runSignupInvitesCommand } from "./signup-invites-command.ts";

// #1074 (ADR-0127): the operator's command for sign-up invites; what each subcommand does is in USAGE.
const logger = createJsonLogger();

try {
  const deps = createDeps(loadConfig(), logger);
  try {
    const { ok, output } = await runSignupInvitesCommand(deps, process.argv.slice(2));
    (ok ? process.stdout : process.stderr).write(output === "" ? "" : `${output}\n`);
    if (!ok) process.exitCode = 1;
  } catch (error) {
    logger.error("signup invites command failed", errorFields(error));
    process.exitCode = 1;
  } finally {
    await Promise.all([closeDb(deps.db), deps.redis.close(), deps.runLauncher.close()]);
  }
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  logger.error("signup invites command refused to run", { reason: error.message });
  process.exit(1);
}
