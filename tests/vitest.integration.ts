import { fileURLToPath } from "node:url";
import { WORKERS } from "./constants.ts";

const here = (file: string): string => fileURLToPath(new URL(file, import.meta.url));

/**
 * Test configuration for the packages that use real Postgres and Redis.
 * `name` becomes part of the names of the package's test databases.
 */
export function integrationTest(name: string) {
  return {
    name,
    include: ["src/**/*.test.ts"],
    globalSetup: [here("./global-setup.ts")],
    setupFiles: [here("./setup.integration.ts")],
    maxWorkers: WORKERS,
  };
}
