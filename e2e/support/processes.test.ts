import assert from "node:assert/strict";
import { test } from "node:test";
import { startService, stopService } from "./processes.ts";

const groupAlive = (groupId: number) => {
  try {
    process.kill(-groupId, 0);
    return true;
  } catch {
    return false;
  }
};

// A parent that starts a child in its process group and exits at once, leaving the child behind.
const ORPHANING_PARENT = [
  "-e",
  'const child = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" }); child.unref(); console.log(child.pid);',
];

// fails if: stopService returns because the main process is gone while what it spawned still runs (review of #236)
test("stopping a service whose main process already exited also stops what it spawned", async () => {
  const service = startService("orphaning parent", ".", ORPHANING_PARENT, {});
  const groupId = service.process.pid;
  assert.ok(groupId);
  try {
    await new Promise<void>((resolve) => service.process.once("exit", () => resolve()));
    assert.equal(groupAlive(groupId), true);

    await stopService(service);

    assert.equal(groupAlive(groupId), false);
  } finally {
    if (groupAlive(groupId)) process.kill(-groupId, "SIGKILL");
  }
});
