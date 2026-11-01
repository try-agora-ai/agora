import { execFileSync, spawn } from "node:child_process";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { chromium } from "@playwright/test";
import { measureSample } from "./measure-web-browser.mjs";
import { formatTable } from "./measure-web-report.mjs";
import { serveBuild } from "./measure-web-server.mjs";

const { values: options } = parseArgs({
  options: {
    profile: { type: "string", default: "both" },
    plain: { type: "boolean", default: false },
    http1: { type: "boolean", default: false },
    help: { type: "boolean" },
  },
});
if (options.help) {
  console.log(
    "Usage: bun run measure:web [--profile mobile|desktop|both] [--plain] [--http1]\nFive production-build samples per profile. HTTP/2 over local TLS and gzip by default; --http1 serves HTTP/1.1 without TLS, the method before #686; --plain reproduces the uncompressed audit. No real API or infrastructure.",
  );
  process.exit(0);
}
if (!["both", "mobile", "desktop"].includes(options.profile)) throw new Error("Unknown profile");
const root = fileURLToPath(new URL("../", import.meta.url));
const allowed = readFileSync("/proc/self/status", "utf8").match(/^Cpus_allowed_list:\s*(.+)$/m)[1];
const cpus = allowed
  .split(",")
  .flatMap((range) => {
    const [from, to = from] = range.split("-").map(Number);
    return Array.from({ length: to - from + 1 }, (_, i) => from + i);
  })
  .slice(0, Math.max(1, Math.floor(Number(execFileSync("nproc", { encoding: "utf8" })) / 2)));
execFileSync("/usr/bin/taskset", ["-pc", cpus.join(","), String(process.pid)], { stdio: "ignore" });
const controller = new AbortController();
const originalTmpDir = process.env.TMPDIR;
let build;
let browser;
let server;
let directory;
let deadline;
const interrupt = (signal) => {
  controller.abort(new Error(`Measurement interrupted: ${signal}`));
  build?.kill("SIGTERM");
};
const onInt = () => interrupt("SIGINT");
const onTerm = () => interrupt("SIGTERM");
process.on("SIGINT", onInt);
process.on("SIGTERM", onTerm);
try {
  directory = execFileSync("/usr/bin/mktemp", ["-d"], { encoding: "utf8" }).trim();
  deadline = setTimeout(() => interrupt("five-minute build deadline"), 300_000);
  build = spawn(
    process.execPath,
    [
      join(root, "apps/web/node_modules/vite/bin/vite.js"),
      "build",
      "--outDir",
      directory,
      "--emptyOutDir",
      "--logLevel",
      "error",
    ],
    { cwd: join(root, "apps/web"), stdio: "inherit", env: { ...process.env, NODE_ENV: "production" } },
  );
  const exit = await new Promise((done, reject) => {
    build.once("error", reject);
    build.once("exit", (code) => done(code));
  });
  build = undefined;
  clearTimeout(deadline);
  if (exit !== 0) throw new Error(`Production build failed (${exit})`);
  controller.signal.throwIfAborted();
  const protocol = options.http1 ? "http/1.1" : "h2";
  server = await serveBuild(directory, !options.plain, { protocol });
  controller.signal.throwIfAborted();
  // Keep Playwright's profiles and artifacts under the same owned mktemp root, including forced-stop mutation checks.
  process.env.TMPDIR = directory;
  browser = await chromium.launch({ headless: true, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
  controller.signal.throwIfAborted();
  const metadata = {
    commit: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
    branch: execFileSync("git", ["branch", "--show-current"], { cwd: root, encoding: "utf8" }).trim(),
    dirty:
      execFileSync("git", ["status", "--porcelain", "--", "apps", "packages", "scripts"], {
        cwd: root,
        encoding: "utf8",
      }).trim() !== "",
    node: process.version,
    chromium: browser.version(),
    cpus,
    encoding: options.plain ? "identity" : "gzip",
    protocol,
    samples: 5,
    buildDirectory: directory,
    pid: process.pid,
  };
  console.log(JSON.stringify(metadata));
  console.log(`Measurement server: ${server.url}; no API, Postgres or Valkey started.`);
  for (const profile of options.profile === "both" ? ["mobile", "desktop"] : [options.profile]) {
    // A profile is a bounded pass, like a latency-lab cell. Never leave shared-host load running indefinitely.
    deadline = setTimeout(() => interrupt("five-minute profile deadline"), 300_000);
    const observations = [];
    for (let sample = 0; sample < 5; sample++) {
      controller.signal.throwIfAborted();
      console.log(`${profile}: sample ${sample + 1}/5`);
      observations.push(await measureSample(browser, server.url, profile, controller.signal, protocol));
    }
    clearTimeout(deadline);
    const rows = Object.entries(observations[0]).map(([label, metric]) => ({
      label,
      profile,
      unit: metric.unit,
      goal: metric.goal,
      samples: observations.map((sample) => sample[label]?.value),
    }));
    const chunks = readdirSync(join(directory, "assets"))
      .filter((name) => name.endsWith(".js"))
      .map((name) => readFileSync(join(directory, "assets", name)));
    const largest = Math.max(...chunks.map((chunk) => chunk.length));
    const largestGzip = Math.max(...chunks.map((chunk) => gzipSync(chunk).length));
    rows.push({
      label: "Largest JS chunk minified",
      profile,
      unit: "bytes",
      goal: "<= 500000",
      samples: Array(5).fill(largest),
    });
    rows.push({
      label: "Largest JS chunk gzip (reference)",
      profile,
      unit: "bytes",
      goal: "reference",
      samples: Array(5).fill(largestGzip),
    });
    rows.push({
      label: "Focus after Esc / axe WCAG 2.2",
      profile,
      goal: "trigger 7/7 / 0 violations",
      manual: "Use test:e2e (#554); not measured here",
    });
    console.log(formatTable(rows));
    console.log(`Raw observations: ${JSON.stringify(observations)}`);
  }
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  clearTimeout(deadline);
  const cleanup = await Promise.allSettled([browser?.close(), server?.close()]);
  for (const result of cleanup) {
    if (result.status === "rejected") {
      console.error("Cleanup failed:", result.reason);
      process.exitCode = 1;
    }
  }
  if (directory) rmSync(directory, { recursive: true, force: true });
  if (originalTmpDir === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = originalTmpDir;
  process.off("SIGINT", onInt);
  process.off("SIGTERM", onTerm);
  console.log(
    cleanup.every((result) => result.status === "fulfilled")
      ? "Cleanup: browser closed, measurement port closed, temporary production build removed."
      : "Cleanup incomplete; see errors above.",
  );
}
