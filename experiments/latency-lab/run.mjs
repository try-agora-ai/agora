import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { AGENT_SPANS, CYCLE, delay, print, READ_SPAN, record, warn } from "./common.mjs";
import { prepare } from "./prepare.mjs";
import { resources } from "./resources.mjs";
import { runMatrix } from "./samples.mjs";

const output = resolve(
  process.env.LAB_OUTPUT ?? `experiments/latency-lab/results/${new Date().toISOString().replaceAll(":", "-")}`,
);
await mkdir(output, { recursive: true });
const iterations = Number(process.env.LAB_SAMPLES ?? 20);
const counts = (process.env.LAB_PEOPLE ?? "1,5,20,50").split(",").map(Number);
const rtts = (process.env.LAB_RTTS ?? "0,100").split(",").map(Number);
const steps = new Set((process.env.LAB_STEPS ?? CYCLE.join(",")).split(","));
const streamLifetimeMs = Number(process.env.LAB_STREAM_LIFETIME_MS ?? 0);
for (const step of steps) if (![...CYCLE, "planned-close"].includes(step)) throw new Error(`Unknown step: ${step}`);
// The shortened lifetime would close the streams in the middle of the other steps' samples: its own pass.
if (steps.has("planned-close") !== Boolean(streamLifetimeMs) || (steps.has("planned-close") && steps.size > 1))
  throw new Error("planned-close runs alone, with LAB_STREAM_LIFETIME_MS");
// Spans the report reads; the rest of the export stays out of the disk.
const KEPT_SPANS = new Set([...AGENT_SPANS, READ_SPAN]);
const scope = resources(output);
let state;
const options = { output, iterations, counts, rtts, steps, streamLifetimeMs };
const cleanup = async () => {
  try {
    await scope.close();
  } finally {
    for (const owned of [`${output}/web`, `${output}/swc-cache`]) await rm(owned, { recursive: true, force: true });
    const spans = (state?.receiver.spans ?? [])
      .filter((span) => KEPT_SPANS.has(span.name))
      .map(({ name, traceId, durationNanos, attributes }) => ({
        name,
        traceId,
        durationNanos,
        runId: attributes["agora.run.id"],
        attributes: Object.fromEntries(
          ["gen_ai.response.time_to_first_token", "agora.gen_ai.time_to_last_token"]
            .filter((key) => typeof attributes[key] === "number")
            .map((key) => [key, attributes[key]]),
        ),
      }));
    await writeFile(`${output}/spans.json`, JSON.stringify(spans));
  }
};
const stopTimer = setInterval(() => {
  if (existsSync(`${output}/STOP`)) {
    clearInterval(stopTimer);
    process.kill(process.pid, "SIGINT");
  }
}, 500);
stopTimer.unref();
try {
  print(`Output: ${output}`);
  scope.own(() => clearInterval(stopTimer));
  state = await prepare(scope, options);
  record(`${output}/metadata.jsonl`, {
    started: new Date().toISOString(),
    pid: process.pid,
    iterations,
    counts,
    rtts,
    steps: [...steps],
    streamLifetimeMs,
    node: process.version,
    postgresPort: new URL(state.stack.databaseUrl).port,
    valkeyPort: new URL(state.stack.redisUrl).port,
    stack: "reduced e2e",
    productionBuild: true,
  });
  await scope.wait(runMatrix(state, options));
  await scope.wait(delay(1000));
  scope.check();
  // Written only after the last sample: a pass without it was interrupted, and the report leaves it out.
  record(`${output}/complete.json`, { finished: new Date().toISOString(), samples: iterations, counts, rtts });
} catch (error) {
  record(`${output}/failure.jsonl`, {
    message: error instanceof Error ? error.message : String(error),
    stack: error instanceof Error ? error.stack : undefined,
  });
  warn(error);
  if (state?.worker) warn(state.worker.output().slice(-4000));
  process.exitCode ||= 1;
} finally {
  await cleanup();
  print(`Cleanup complete. Results: ${output}`);
}
