import { fileURLToPath } from "node:url";
import { WORKERS } from "./constants.ts";

declare module "vitest" {
  export interface ProvidedContext {
    /** The migrations of the service under test, from its `integrationTest(…, { migrationsDir })`. */
    migrationsDir?: string;
    /** The test S3 server, `http://<access key>:<secret>@host:port`, from TEST_S3_URL; unset when it is. */
    s3Url?: string;
  }
}

const here = (file: string): string => fileURLToPath(new URL(file, import.meta.url));

/**
 * Test configuration for the packages that use real Postgres and Redis.
 * `name` becomes part of the names of the package's test databases. `migrationsDir` is the folder of the service whose
 * database the package tests (ADR-0004); left out, the API's, in packages/domain.
 */
export function integrationTest(name: string, options: { migrationsDir?: string } = {}) {
  return {
    name,
    include: ["src/**/*.test.ts"],
    globalSetup: [here("./global-setup.ts")],
    setupFiles: [here("./setup.integration.ts")],
    maxWorkers: WORKERS,
    ...(options.migrationsDir === undefined ? {} : { provide: { migrationsDir: options.migrationsDir } }),
  };
}
