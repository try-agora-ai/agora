import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

// The only test-support file that reads environment variables.

type TestEnv = {
  adminUrl: string | undefined;
  redisUrl: string | undefined;
  /** Set by `scripts/cloud/session-start.sh` when the cloud session runs on the image's Redis instead of Valkey. */
  redisIsCloudFallback: boolean;
  onGithubActions: boolean;
};

/** Where the test Postgres and Redis are, from the environment or, failing that, from the root `.env`. */
export function loadTestEnv(): TestEnv {
  const envFile = fileURLToPath(new URL("../.env", import.meta.url));
  if (existsSync(envFile)) process.loadEnvFile(envFile); // does not override what is already in the environment
  return {
    adminUrl: process.env.TEST_DATABASE_ADMIN_URL,
    redisUrl: process.env.TEST_REDIS_URL,
    redisIsCloudFallback: process.env.AGORA_CLOUD_REDIS_FALLBACK === "true",
    onGithubActions: process.env.GITHUB_ACTIONS === "true",
  };
}

/** Vitest numbers its workers from 1 to `maxWorkers`. */
export const vitestWorkerId = (): number => Number(process.env.VITEST_POOL_ID);
