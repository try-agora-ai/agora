// ADR-0033: the telemetry first, as the API loads it, so the ledger entries the command writes reach the counter.
import "./instrument.ts";
import { closeDb, createJsonLogger, errorFields } from "@agora/domain";
import { shutdownTelemetry } from "@agora/telemetry";
import { ConfigError, loadConfig } from "./config.ts";
import { runCreditsCommand } from "./credits-command.ts";
import { createDeps } from "./deps.ts";

// #1318 (ADR-0146): the operator's command for a workspace's credits; what each subcommand does is in USAGE.
const logger = createJsonLogger();

try {
  const deps = createDeps(loadConfig(), logger);
  try {
    const { ok, output } = await runCreditsCommand(deps, process.argv.slice(2));
    (ok ? process.stdout : process.stderr).write(output === "" ? "" : `${output}\n`);
    if (!ok) process.exitCode = 1;
  } catch (error) {
    logger.error("credits command failed", errorFields(error));
    process.exitCode = 1;
  } finally {
    await Promise.all([closeDb(deps.db), deps.redis.close(), deps.runLauncher.close()]);
    // A short command exits before the periodic export: the counter is sent now, or dropped after 3 s.
    await shutdownTelemetry(3_000);
  }
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  logger.error("credits command refused to run", { reason: error.message });
  process.exit(1);
}
