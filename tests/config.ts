import { existsSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// The only test-support file that reads environment variables.

type TestEnv = {
  adminUrl: string | undefined;
  redisUrl: string | undefined;
  /** Set by `scripts/cloud/session-start.sh` when the cloud session runs on the image's Redis instead of Valkey. */
  redisIsCloudFallback: boolean;
  /** True only inside a Claude Code cloud session, the one place where the stand-in is allowed. */
  inCloudSession: boolean;
  /** The S3 server of the Connectors' tests (compose.yaml, `s3`), with its credentials in the URL. */
  s3Url: string | undefined;
};

/** Where the test Postgres and Redis are, from the environment or, failing that, from the root `.env`. */
export function loadTestEnv(): TestEnv {
  // Read before `.env` is loaded: only the session itself may say it is a cloud session, never a line in `.env`.
  const inCloudSession = process.env.CLAUDE_CODE_REMOTE === "true";
  const envFile = fileURLToPath(new URL("../.env", import.meta.url));
  if (existsSync(envFile)) process.loadEnvFile(envFile); // does not override what is already in the environment
  return {
    adminUrl: process.env.TEST_DATABASE_ADMIN_URL,
    redisUrl: process.env.TEST_REDIS_URL,
    redisIsCloudFallback: process.env.AGORA_CLOUD_REDIS_FALLBACK === "true",
    inCloudSession,
    s3Url: process.env.TEST_S3_URL || undefined,
  };
}

/** Vitest numbers its workers from 1 to `maxWorkers`. */
export const vitestWorkerId = (): number => Number(process.env.VITEST_POOL_ID);

/** Keeps the environment as it is now, but for the names `skip` leaves out; the function returned brings it back. */
export function snapshotEnv(skip: (name: string) => boolean): () => void {
  const kept = { ...process.env };
  return () => {
    for (const name of Object.keys(process.env)) {
      if (!skip(name) && !(name in kept)) delete process.env[name];
    }
    for (const [name, value] of Object.entries(kept)) {
      if (!skip(name) && process.env[name] !== value) process.env[name] = value;
    }
  };
}

// #1139: where the tests keep Temporal's server binaries. The SDK's default is /tmp, which a restart of the machine
// empties, and the next test that started a server spent the download (126 MB) inside its own time. Only
// `bun run temporal:prepare` downloads; a test runs the binary it prepared, or fails saying how to prepare it.

/** The user's cache (XDG), outside /tmp. The Actions cache restores the same path (`.github/workflows/ci.yml`). */
export function temporalDir(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  return join(env.XDG_CACHE_HOME || join(home, ".cache"), "agora", "temporal");
}

/** The server a test starts: `createLocal`'s development server, or `createTimeSkipping`'s. */
export type TemporalServer = "local" | "time-skipping";

/** The name the SDK gives each server's binary (`@temporalio/core-bridge`, cached-download), by the SDK's version. */
export function temporalBinary(server: TemporalServer, version: string): string {
  const name = server === "local" ? "temporal-sdk-typescript" : "temporal-test-server-sdk-typescript";
  return `${name}-${version}${process.platform === "win32" ? ".exe" : ""}`;
}

const sdkVersion = (): string => createRequire(import.meta.url)("@temporalio/testing/package.json").version;

/** The preparation's executable: the SDK downloads into the cache. It does not create the directory, so this does. */
export function temporalDownload(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): { type: "cached-download"; downloadDir: string } {
  const downloadDir = temporalDir(env, home);
  mkdirSync(downloadDir, { recursive: true });
  return { type: "cached-download", downloadDir };
}

/**
 * The executable for `TestWorkflowEnvironment.createLocal` (or `createTimeSkipping`, with "time-skipping"):
 * the prepared binary, never a download inside the test.
 */
export function temporalExecutable(
  server: TemporalServer = "local",
  {
    env = process.env,
    home = homedir(),
    version = sdkVersion(),
  }: { env?: NodeJS.ProcessEnv; home?: string; version?: string } = {},
): { type: "existing-path"; path: string } {
  const path = join(temporalDir(env, home), temporalBinary(server, version));
  if (!existsSync(path)) {
    throw new Error(`Temporal's test server binary is missing at ${path}. Run \`bun run temporal:prepare\` once.`);
  }
  return { type: "existing-path", path };
}
