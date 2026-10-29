import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";

export default {
  configFile: false,
  testRunner: "vitest",
  plugins: [fileURLToPath(import.meta.resolve("@stryker-mutator/vitest-runner"))],
  concurrency: Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2))),
  // ADR-0075: workspace links require in-place instrumentation; only selected sources may be rewritten.
  inPlace: true,
  disableTypeChecks: false,
  reporters: ["clear-text", "progress"],
};
