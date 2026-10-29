import { defineConfig, devices } from "@playwright/test";

// The end-to-end journeys (#23), run by `bun run test:e2e`. One worker: the journeys share one stack and one run
// worker, which the restart of step 5 stops and starts again.
export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.ts",
  globalSetup: "./global-setup.ts",
  fullyParallel: false,
  workers: 1,
  forbidOnly: true,
  retries: 0,
  // A journey waits on the run worker: bundling its workflows at each start, Temporal handing a run on after the
  // restart, and the attempts of a provider that is down. None of these is a wait for a race to settle.
  timeout: 180_000,
  expect: { timeout: 20_000 },
  reporter: [["list"], ["html", { outputFolder: "../node_modules/.cache/e2e-report", open: "never" }]],
  outputDir: "../node_modules/.cache/e2e-results",
  use: { ...devices["Desktop Chrome"], trace: "retain-on-failure" },
});
