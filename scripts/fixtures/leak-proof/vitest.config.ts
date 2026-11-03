import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const hook = fileURLToPath(new URL("../../../tests/setup.reset-after-file.ts", import.meta.url));

// Both files in one process, as in the packages with `isolate: false`. Run by scripts/reset-after-file.test.mjs.
export default defineConfig({
  test: {
    include: ["*.leak.ts"],
    isolate: false,
    maxWorkers: 1,
    setupFiles: process.env.LEAK_PROOF_WITHOUT_HOOK === "true" ? [] : [hook],
  },
});
