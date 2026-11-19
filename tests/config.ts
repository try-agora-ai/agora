import { existsSync, mkdirSync } from "node:fs";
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

// #1139: where the tests keep Temporal's server binary. The SDK's default is /tmp, which a restart of the machine empties,
// and the next test that started a server spent the download (126 MB, close to a minute) inside its own time.
// `bun run temporal:prepare` fills this directory before the tests; every TestWorkflowEnvironment.createLocal reads it.

/** The user's cache (XDG), outside /tmp. The Actions cache restores the same path (`.github/workflows/ci.yml`). */
export function temporalDir(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  return join(env.XDG_CACHE_HOME || join(home, ".cache"), "agora", "temporal");
}

/**
 * The executable for `TestWorkflowEnvironment.createLocal({ server: { executable } })`. The binary's name pins the SDK's
 * version, so a new SDK downloads its own; the lifetime only replaces the SDK's one day, after which it deleted a kept or
 * restored binary and downloaded it again inside a test.
 */
export function temporalExecutable(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): { type: "cached-download"; downloadDir: string; ttl: "3650d" } {
  const downloadDir = temporalDir(env, home);
  // The SDK does not create it: without `bun run temporal:prepare`, a test would fail instead of downloading.
  mkdirSync(downloadDir, { recursive: true });
  return { type: "cached-download", downloadDir, ttl: "3650d" };
}
