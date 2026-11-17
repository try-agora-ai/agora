import { defineConfig } from "vitest/config";

// ci-plan.mjs (#1093): a package's tests that only read the repository's files, run on their own when the rest of the
// package's suite does not. They use no database, and the package's own configuration takes a minute to prepare one.
export default defineConfig({ test: { include: ["src/**/*.test.ts"] } });
