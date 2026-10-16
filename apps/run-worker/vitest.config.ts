import { defineConfig } from "vitest/config";
import { integrationTest } from "../../tests/vitest.integration.ts";

export default defineConfig({
  test: {
    ...integrationTest("worker"),
    // A workflow test waits on Temporal's own clock: a heartbeat timeout, the interval between two attempts, the
    // shutdown of a worker. Each of those takes seconds by design; none is a wait for a race to settle.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
