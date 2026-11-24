import { createJsonLogger, errorFields } from "@agora/domain";
import { ConfigError, loadPaymentsCommandConfig } from "./config.ts";
import { runPaymentsCommand } from "./payments-command.ts";

// ADR-0150: the operator's command for the paid plans' prices in Stripe's test mode; what it does is in USAGE.
const logger = createJsonLogger();

try {
  const stripe = loadPaymentsCommandConfig();
  try {
    const { ok, output } = await runPaymentsCommand(stripe, process.argv.slice(2));
    (ok ? process.stdout : process.stderr).write(`${output}\n`);
    if (!ok) process.exitCode = 1;
  } catch (error) {
    logger.error("payments command failed", errorFields(error));
    process.exitCode = 1;
  }
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  logger.error("payments command refused to run", { reason: error.message });
  process.exit(1);
}
