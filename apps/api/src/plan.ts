// ADR-0033: the telemetry first, as the API loads it, so the ledger entries a plan's cycle grants reach the counter.
import "./instrument.ts";
import { closeDb, createJsonLogger, errorFields } from "@agora/domain";
import { shutdownTelemetry } from "@agora/telemetry";
import { ConfigError, loadConfig } from "./config.ts";
import { createDeps } from "./deps.ts";
import { runPlanCommand } from "./plan-command.ts";

// #1325 (ADR-0149): the operator's command for a workspace's plan; what each subcommand does is in USAGE.
const logger = createJsonLogger();

try {
  const deps = createDeps(loadConfig(), logger);
  try {
    const { ok, output } = await runPlanCommand(deps, process.argv.slice(2));
    (ok ? process.stdout : process.stderr).write(output === "" ? "" : `${output}\n`);
    if (!ok) process.exitCode = 1;
  } catch (error) {
    logger.error("plan command failed", errorFields(error));
    process.exitCode = 1;
  } finally {
    await Promise.all([closeDb(deps.db), deps.redis.close(), deps.runLauncher.close()]);
    // A short command exits before the periodic export: the counter is sent now, or dropped after 3 s.
    await shutdownTelemetry(3_000);
  }
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  logger.error("plan command refused to run", { reason: error.message });
  process.exit(1);
}
