import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import pg from "pg";
import { loadTestEnv } from "../../tests/config.ts";
import { checkCleanup } from "./check-cleanup.mjs";

// Every thread's children, not only the main thread's: /proc/<pid>/task/<tid>/children lists what that thread forked,
// and Temporal's native runtime starts the dev server from one of its own threads. At the barrier that server is the
// only child; the API, a child of the main thread, starts later and is a race (#859).
async function descendants(pid) {
  const threads = await readdir(`/proc/${pid}/task`).catch(() => []);
  const lists = await Promise.all(
    threads.map((tid) => readFile(`/proc/${pid}/task/${tid}/children`, "utf8").catch(() => "")),
  );
  const ids = [...new Set(lists.join(" ").trim().split(/\s+/).filter(Boolean).map(Number))];
  return [...ids, ...(await Promise.all(ids.map(descendants))).flat()];
}
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// fails if: interruption before startLabStack returns leaks its database or Temporal, or the receipt hides them.
for (const signal of ["SIGTERM", "SIGINT"]) {
  test(`${signal} during startup leaves no database or child process and accounts for the resources`, {
    timeout: 60000,
  }, async () => {
    const root = await mkdtemp(join(tmpdir(), "latency-startup-"));
    const { adminUrl } = loadTestEnv();
    const admin = new pg.Client({ connectionString: adminUrl });
    const tagged = new URL(adminUrl);
    const tag = `lab-startup-${process.pid}-${signal}`;
    tagged.searchParams.set("application_name", tag);
    const affinity = (await readFile("/proc/self/status", "utf8")).match(/^Cpus_allowed_list:\s*(.+)$/m)[1];
    const cpus = affinity.split(",").flatMap((part) => {
      const [from, to = from] = part.split("-").map(Number);
      return Array.from({ length: to - from + 1 }, (_, i) => from + i);
    });
    const child = spawn(
      "/usr/bin/taskset",
      [
        "-c",
        cpus.slice(0, Math.max(1, Math.floor(cpus.length / 2))).join(","),
        process.execPath,
        "experiments/latency-lab/run.mjs",
      ],
      {
        env: {
          ...process.env,
          TEST_DATABASE_ADMIN_URL: tagged.href,
          LAB_OUTPUT: join(root, "cycle"),
          LAB_PEOPLE: "1",
          LAB_RTTS: "0",
          LAB_STEPS: "message",
          LAB_SAMPLES: "1",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const exited = once(child, "exit");
    let output = "";
    let pids = [];
    let database;
    try {
      await admin.connect();
      await new Promise((resolve, reject) => {
        const keep = (chunk) => {
          output += chunk;
          if (output.includes("Temporal Server")) resolve();
        };
        child.stdout.on("data", keep);
        child.stderr.on("data", keep);
        child.once("exit", () => reject(new Error(`Startup ended before Temporal: ${output}`)));
        child.once("error", reject);
      });
      const { rows } = await admin.query("select query from pg_stat_activity where application_name = $1", [tag]);
      database = rows
        .map((row) => row.query.match(/CREATE DATABASE "?(agora_test_latency_[a-f0-9]+)"?/i)?.[1])
        .find(Boolean);
      assert.ok(database, "the startup barrier has a real database");
      pids = await descendants(child.pid);
      assert.ok(pids.length > 0, "the startup barrier has a real child process");
      child.kill(signal);
      await exited;
      const remaining = await admin.query("select datname from pg_database where datname = $1", [database]);
      assert.deepEqual(remaining.rows, [], "startup database must be dropped");
      assert.deepEqual(pids.filter(alive), [], "startup children must be stopped");
      const receipt = await checkCleanup(root);
      assert.equal(receipt.ownedDatabases, 1);
      assert.equal(receipt.temporalAddresses, 1);
      assert.deepEqual(receipt.remainingDatabases, []);
      assert.deepEqual(receipt.temporalListening, []);
      assert.deepEqual(receipt.livePids, []);
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGTERM");
        await exited;
      }
      // Even the red run only removes resources observed under this test's child and tagged connection.
      for (const pid of pids.reverse()) if (alive(pid)) process.kill(pid, "SIGTERM");
      if (database) await admin.query(`DROP DATABASE IF EXISTS ${admin.escapeIdentifier(database)} WITH (FORCE)`);
      await admin.end();
      await rm(root, { recursive: true, force: true });
    }
  });
}
