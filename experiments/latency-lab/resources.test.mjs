import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

// In a child process: the scope's signal handler sets process.exitCode, which would mark this test runner as failed.
// Ordered by events, not delays: this listener runs after the scope's own SIGTERM handler, the probe rejects only
// after wait() refused it, and one setImmediate lets Node report an unobserved rejection before close().
const script = `
import { once } from "node:events";
import { resources } from "./experiments/latency-lab/resources.mjs";
const scope = resources(process.env.OUTPUT);
scope.own(() => console.log("disposed"));
const interrupted = once(process, "SIGTERM");
const alive = setInterval(() => {}, 60000); // signal watchers do not hold the event loop open
process.kill(process.pid, "SIGTERM");
await interrupted;
clearInterval(alive);
let fail;
const probe = new Promise((_, reject) => {
  fail = reject;
});
await scope.wait(probe).catch((error) => console.log("wait:", error.message));
fail(new Error("service exited before it was ready"));
await new Promise((done) => setImmediate(done));
await scope.close();
console.log("closed");
`;

// fails if: a promise handed to wait() after the interruption rejects unobserved and crashes the cleanup (#859).
test("an interrupted wait leaves its late rejection observed, so cleanup still runs", async () => {
  const output = await mkdtemp(join(tmpdir(), "latency-resources-"));
  try {
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
      env: { ...process.env, OUTPUT: output },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const [code] = await once(child, "exit");
    assert.equal(stdout, "wait: Interrupted by SIGTERM\ndisposed\nclosed\n", stderr);
    assert.equal(code, 143);
  } finally {
    await rm(output, { recursive: true, force: true });
  }
});
