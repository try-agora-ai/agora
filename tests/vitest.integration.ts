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
 * database the package tests (ADR-0004); left out, the API's, in packages/domain. `isolate: true` gives each test file
 * a new process, for a package where sharing one costs more than it saves.
 */
export function integrationTest(name: string, options: { migrationsDir?: string; isolate?: boolean } = {}) {
  return {
    name,
    include: ["src/**/*.test.ts"],
    globalSetup: [here("./global-setup.ts")],
    setupFiles: [here("./setup.integration.ts"), here("./setup.reset-after-file.ts")],
    maxWorkers: WORKERS,
    // #819: a worker keeps its modules between test files; setup.reset-after-file.ts undoes what a file changed.
    isolate: options.isolate ?? false,
    // #819: a third of the time of running one test file. Off in the web, whose CSS is built from the other files.
    experimental: { fsModuleCache: true },
    ...(options.migrationsDir === undefined ? {} : { provide: { migrationsDir: options.migrationsDir } }),
  };
}
