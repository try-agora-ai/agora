// `bun run temporal:prepare` (#1139): downloads Temporal's server binaries into the tests' cache (tests/config.ts) when
// they are missing, so no test spends a download inside its own time. It runs after the install in the local CI
// (scripts/ci-plan.mjs) and in the Actions jobs that start a server (.github/workflows/ci.yml).
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { temporalExecutable } from "../tests/config.ts";

const EXE = process.platform === "win32" ? ".exe" : "";

/**
 * The servers the tests start, each with the binary the SDK downloads for it (`@temporalio/core-bridge`,
 * cached-download): the development server of `createLocal`, and the time-skipping one of `createTimeSkipping`
 * (room-checkpoint.wf.test.ts). The SDK downloads only on a start, so `start` starts the server and stops it.
 * @param {string} version the version of `@temporalio/testing`, which names the binaries
 * @param {{ createLocal: Function, createTimeSkipping: Function }} environment `TestWorkflowEnvironment`
 */
export function temporalServers(version, environment) {
  // Called on `environment`: the SDK's static methods read the class from `this`.
  const startAndStop = (create) => async (executable) => {
    const env = await environment[create]({ server: { executable } });
    await env.teardown();
  };
  return [
    { binary: `temporal-sdk-typescript-${version}`, start: startAndStop("createLocal") },
    { binary: `temporal-test-server-sdk-typescript-${version}`, start: startAndStop("createTimeSkipping") },
  ];
}

/**
 * @param {{ executable: { downloadDir: string }, servers: { binary: string, start: Function }[] }} options
 *   `executable` is tests/config.ts's.
 * @returns {Promise<{ binary: string, outcome: "present" | "downloaded" }[]>}
 */
export async function prepareTemporal({ executable, servers }) {
  const outcomes = [];
  for (const { binary, start } of servers) {
    const path = join(executable.downloadDir, `${binary}${EXE}`);
    if (existsSync(path)) {
      outcomes.push({ binary, outcome: "present" });
      continue;
    }
    await start(executable);
    if (!existsSync(path))
      throw new Error(`Temporal's server started, but ${path} is not there: the tests would download it again.`);
    outcomes.push({ binary, outcome: "downloaded" });
  }
  return outcomes;
}

if (import.meta.main) {
  const require = createRequire(import.meta.url);
  const { version } = require("@temporalio/testing/package.json");
  const { TestWorkflowEnvironment } = await import("@temporalio/testing");
  const executable = temporalExecutable();
  for (const server of temporalServers(version, TestWorkflowEnvironment)) {
    const started = Date.now();
    const [{ outcome }] = await prepareTemporal({ executable, servers: [server] });
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    console.log(`${server.binary} ${outcome} in ${executable.downloadDir} (${seconds} s).`);
  }
}
