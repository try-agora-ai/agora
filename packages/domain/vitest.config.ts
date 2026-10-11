import { defineConfig } from "vitest/config";
import { integrationTest } from "../../tests/vitest.integration.ts";

export default defineConfig({ test: integrationTest("domain") });
