import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { integrationTest } from "../../tests/vitest.integration.ts";

const base = integrationTest("api");

export default defineConfig({
  test: {
    ...base,
    setupFiles: [fileURLToPath(new URL("./src/testing/route-metrics.ts", import.meta.url)), ...base.setupFiles],
  },
});
