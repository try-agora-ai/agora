import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { checkCleanup } from "./check-cleanup.mjs";
import { CYCLE, print, warn } from "./common.mjs";
import { buildReport } from "./report.mjs";

const USAGE = `Usage:
  bun run lab:latency [--people 1,5,20,50] [--rtt 0,100] [--steps ${CYCLE.join(",")},planned-close]
                      [--samples 20] [--lifetime-ms 3000] [--output <dir>]
  bun run lab:latency report <run dir>... [--to <file>]

Runs the matrix with half of this process's CPUs and writes <run dir>/REPORT.md. A run with fewer than 20 samples is a
smoke: its cells are refused by the report.`;

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    people: { type: "string", default: "1,5,20,50" },
    rtt: { type: "string", default: "0,100" },
    steps: { type: "string", default: [...CYCLE, "planned-close"].join(",") },
    samples: { type: "string", default: "20" },
    "lifetime-ms": { type: "string", default: "3000" },
    output: { type: "string" },
    to: { type: "string" },
    help: { type: "boolean", default: false },
  },
});
if (options.help) {
  print(USAGE);
  process.exit(0);
}
if (positionals[0] === "report") {
  const runs = positionals.slice(1).map((run) => resolve(run));
  if (!runs.length) throw new Error(USAGE);
  const to = resolve(options.to ?? join(runs[0], "REPORT.md"));
  writeFileSync(to, buildReport(runs));
  print(`Report written: ${to}`);
  process.exit(0);
}
if (positionals.length) throw new Error(USAGE);

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
// The affinity this process got (taskset, a container), not the machine's: the lab takes half of it, at most.
const allowed = readFileSync("/proc/self/status", "utf8").match(/^Cpus_allowed_list:\s*(.+)$/m)?.[1] ?? "0";
const cpuList = allowed.split(",").flatMap((part) => {
  const [from, to = from] = part.split("-").map(Number);
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
});
const cpus = cpuList.slice(0, Math.max(1, Math.floor(cpuList.length / 2)));
const steps = options.steps.split(",");
const directory = resolve(
  options.output ?? `experiments/latency-lab/results/${new Date().toISOString().replaceAll(":", "-")}`,
);
if (existsSync(directory)) throw new Error(`The run directory already exists: ${directory}`);
mkdirSync(directory, { recursive: true });
writeFileSync(
  join(directory, "run.json"),
  `${JSON.stringify(
    {
      directory,
      started: new Date().toISOString(),
      commit: git("rev-parse", "HEAD"),
      branch: git("rev-parse", "--abbrev-ref", "HEAD"),
      // Only what would change the measured code: the lab's own results are ignored by Git.
      dirty: git("status", "--porcelain", "--", "apps", "packages", "e2e", "tests") !== "",
      host: hostname(),
      cpus: cpus.join(","),
      cpuCount: cpus.length,
      node: process.version,
      options,
    },
    null,
    2,
  )}\n`,
);

// The shortened lifetime of planned-close would cut the streams under every other step: it gets a pass of its own.
const passes = [
  { name: "cycle", steps: steps.filter((step) => step !== "planned-close"), env: {} },
  {
    name: "planned-close",
    steps: steps.filter((step) => step === "planned-close"),
    env: { LAB_STREAM_LIFETIME_MS: options["lifetime-ms"] },
  },
].filter((pass) => pass.steps.length);

let child;
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    // run.mjs cleans up on the signal; this process waits for it and writes no report for the cut pass.
    child?.kill(signal);
  });
let failed = false;
for (const pass of passes) {
  print(`Pass ${pass.name}: ${pass.steps.join(", ")}`);
  child = spawn("/usr/bin/taskset", ["-c", cpus.join(","), process.execPath, "experiments/latency-lab/run.mjs"], {
    stdio: "inherit",
    env: {
      ...process.env,
      ...pass.env,
      LAB_OUTPUT: join(directory, pass.name),
      LAB_SAMPLES: options.samples,
      LAB_PEOPLE: options.people,
      LAB_RTTS: options.rtt,
      LAB_STEPS: pass.steps.join(","),
      RAYON_NUM_THREADS: "4",
      TOKIO_WORKER_THREADS: "4",
      UV_THREADPOOL_SIZE: "4",
    },
  });
  const code = await new Promise((done) => child.once("exit", (exit, signal) => done(signal ? 1 : exit)));
  child = undefined;
  if (code !== 0) {
    failed = true;
    warn(`Pass ${pass.name} did not finish (exit ${code}); it stays out of the report.`);
    break;
  }
}
const cleanup = await checkCleanup(directory);
print(
  `Cleanup: ${cleanup.livePids.length} live PIDs, ${cleanup.remainingDatabases.length} of ${cleanup.ownedDatabases} databases left, ${cleanup.temporalListening.length} of ${cleanup.temporalAddresses} Temporal answering; checkout Postgres ${cleanup.postgresPort} and Valkey ${cleanup.valkeyPort} still answer.`,
);
writeFileSync(join(directory, "REPORT.md"), buildReport([directory]));
print(`Report written: ${join(directory, "REPORT.md")}`);
const dirty =
  cleanup.livePids.length ||
  cleanup.remainingDatabases.length ||
  cleanup.temporalListening.length ||
  cleanup.listeningAddresses.length ||
  cleanup.passesWithoutManifest.length;
process.exitCode = failed || dirty ? 1 : 0;
