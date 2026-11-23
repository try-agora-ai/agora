import { defineConfig } from "vitest/config";

// ci-plan.mjs (#1093): a package's tests that only read the repository's files, run on their own when the rest of the
// package's suite does not. They use no database, and the package's own configuration takes a minute to prepare one.
// #1280: a guard that starts Biome once per case takes seconds under load, as in its package's own configuration.
export default defineConfig({ test: { include: ["src/**/*.test.ts"], testTimeout: 60_000 } });
