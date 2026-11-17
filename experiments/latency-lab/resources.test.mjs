import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

// In a child process: the scope's signal handler sets process.exitCode, which would mark this test runner as failed.
const script = `
import { resources } from "./experiments/latency-lab/resources.mjs";
const scope = resources(process.env.OUTPUT);
scope.own(() => console.log("disposed"));
process.kill(process.pid, "SIGTERM");
await new Promise((done) => setTimeout(done, 100));
const probe = new Promise((_, reject) => setTimeout(() => reject(new Error("service exited before it was ready")), 50));
await scope.wait(probe).catch((error) => console.log("wait:", error.message));
await new Promise((done) => setTimeout(done, 200));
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
