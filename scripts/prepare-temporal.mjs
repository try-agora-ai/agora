// `bun run temporal:prepare` (#1139): downloads Temporal's server binary into the tests' cache (tests/config.ts) when
// it is missing, so no test spends the download inside its own time. It runs after the install in the local CI
// (scripts/ci-plan.mjs) and in the Actions jobs that start a server (.github/workflows/ci.yml).
import { existsSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { temporalExecutable } from "../tests/config.ts";

/** The name the SDK gives the binary it downloads (`@temporalio/core-bridge`, cached-download). */
const binaryName = (version) => `temporal-sdk-typescript-${version}${process.platform === "win32" ? ".exe" : ""}`;

/**
 * @param {{ dir: string, version: string, start: (executable: object) => Promise<void> }} options `start` starts a
 *   server with the executable and stops it: the SDK downloads only on a start.
 * @returns {Promise<"present" | "downloaded">}
 */
export async function prepareTemporal({ dir, version, start }) {
  const binary = join(dir, binaryName(version));
  if (existsSync(binary)) return "present";
  mkdirSync(dir, { recursive: true });
  await start({ ...temporalExecutable(), downloadDir: dir });
  if (!existsSync(binary))
    throw new Error(`Temporal's server started, but ${binary} is not there: the tests would download it again.`);
  return "downloaded";
}

if (import.meta.main) {
  const require = createRequire(import.meta.url);
  const { version } = require("@temporalio/testing/package.json");
  const { TestWorkflowEnvironment } = await import("@temporalio/testing");
  const { downloadDir } = temporalExecutable();
  const started = Date.now();
  const outcome = await prepareTemporal({
    dir: downloadDir,
    version,
    start: async (executable) => {
      const env = await TestWorkflowEnvironment.createLocal({ server: { executable } });
      await env.teardown();
    },
  });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`Temporal's server binary ${outcome} in ${downloadDir} (${seconds} s).`);
}
