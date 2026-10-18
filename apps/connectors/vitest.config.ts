import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { integrationTest } from "../../tests/vitest.integration.ts";

export default defineConfig({
  test: {
    // ADR-0004: the test databases are made from this service's migrations, not the API's.
    ...integrationTest("connectors", { migrationsDir: fileURLToPath(new URL("./migrations", import.meta.url)) }),
    // A workflow test waits on Temporal's own clock: the interval between two attempts of the upsert.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
