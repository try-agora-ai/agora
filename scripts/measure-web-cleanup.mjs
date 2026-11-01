// Explicit browser-dependent lifecycle check; the performance run itself stays out of verify (#456).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { fileURLToPath } from "node:url";

// Linux attaches each child to the thread that spawned it, not necessarily to the main thread.
const descendants = (pid) => {
  let tasks;
  try {
    tasks = readdirSync(`/proc/${pid}/task`);
  } catch {
    return [];
  }
  const children = tasks.flatMap((tid) => {
    try {
      return readFileSync(`/proc/${pid}/task/${tid}/children`, "utf8").trim().split(/\s+/).filter(Boolean).map(Number);
    } catch {
      return [];
    }
  });
  return [...new Set(children)].flatMap((child) => [child, ...descendants(child)]);
};
const alive = (pid) => {
  try {
    return !/\) Z /.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch {
    return false;
  }
};

for (const signal of ["SIGINT", "SIGTERM"]) {
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL("./measure-web.mjs", import.meta.url)), "--profile", "desktop"],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  let output = "";
  let owned = [];
  let profiles = [];
  let metadata;
  let url;
  let interrupted = false;
  let timedOut = false;
  let shutdown;
  const timeout = setTimeout(() => {
    timedOut = true;
    child.kill("SIGKILL");
  }, 45_000);
  const exited = new Promise((done, reject) => {
    child.once("error", reject);
    child.once("exit", (code, stoppedBy) => done({ code, stoppedBy }));
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });
  child.stdout.on("data", (chunk) => {
    output += chunk;
    if (interrupted || !output.includes("desktop: sample 1/5")) return;
    metadata = JSON.parse(output.split("\n").find((line) => line.startsWith('{"commit":')));
    url = output.match(/Measurement server: (https:\/\/127\.0\.0\.1:\d+)/)[1];
    owned = descendants(child.pid);
    profiles = owned.flatMap((pid) => {
      try {
        const command = readFileSync(`/proc/${pid}/cmdline`, "utf8");
        // Chromium can rewrite argv into one space-separated string ending in a single NUL.
        const profile = command.match(/--user-data-dir=([^\0]*?)(?=\0| --|$)/)?.[1];
        return profile ? [profile] : [];
      } catch {
        return [];
      }
    });
    interrupted = true;
    child.kill(signal);
    shutdown = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, 10_000);
  });
  try {
    const exit = await exited;
    assert.equal(timedOut, false, output);
    assert.equal(interrupted, true, output);
    assert.equal(exit.code, 1, output);
    assert.equal(profiles.length, 1, JSON.stringify({ owned, profiles, metadata }));
    assert.equal(
      profiles.every((path) => path.startsWith(`${metadata.buildDirectory}/`)),
      true,
    );
    assert.deepEqual(profiles.filter(existsSync), []);
    assert.match(output, /Cleanup: browser closed, measurement port closed, temporary production build removed/);
    assert.equal(existsSync(metadata.buildDirectory), false);
    // #686: the server speaks TLS with its own certificate, which fetch refuses even while it listens: the port is
    // tried bare.
    await assert.rejects(
      new Promise((done, reject) =>
        connect(Number(new URL(url).port), "127.0.0.1")
          .once("connect", done)
          .once("error", reject),
      ),
      { code: "ECONNREFUSED" },
    );
    assert.deepEqual(owned.filter(alive), []);
    console.log(`${signal}: assertions passed; ${owned.length} child PIDs gone, port closed, build removed`);
  } finally {
    clearTimeout(timeout);
    clearTimeout(shutdown);
    // Only the child tree recorded from this check, even if a mutation left Chrome behind.
    for (const pid of [...owned].reverse()) {
      if (alive(pid)) process.kill(pid, "SIGKILL");
    }
    if (alive(child.pid)) child.kill("SIGKILL");
    if (metadata) rmSync(metadata.buildDirectory, { recursive: true, force: true });
  }
}
