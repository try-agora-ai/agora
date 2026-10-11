import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

// The only test-support file that reads environment variables.

/** Where the test Postgres and Redis are, from the environment or, failing that, from the root `.env`. */
export function loadTestEnv(): { adminUrl: string | undefined; redisUrl: string | undefined } {
  const envFile = fileURLToPath(new URL("../.env", import.meta.url));
  if (existsSync(envFile)) process.loadEnvFile(envFile); // does not override what is already in the environment
  return { adminUrl: process.env.TEST_DATABASE_ADMIN_URL, redisUrl: process.env.TEST_REDIS_URL };
}

/** Vitest numbers its workers from 1 to `maxWorkers`. */
export const vitestWorkerId = (): number => Number(process.env.VITEST_POOL_ID);
