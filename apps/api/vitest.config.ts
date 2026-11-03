import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { integrationTest } from "../../tests/vitest.integration.ts";

const base = integrationTest("api");
const routeMetrics = fileURLToPath(new URL("../../tests/setup.route-metrics.ts", import.meta.url));

export default defineConfig({ test: { ...base, setupFiles: [routeMetrics, ...base.setupFiles] } });
