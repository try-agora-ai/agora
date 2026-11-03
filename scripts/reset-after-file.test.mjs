import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("./fixtures/leak-proof/", import.meta.url));
const vitest = fileURLToPath(new URL("../node_modules/vitest/vitest.mjs", import.meta.url));

const run = (env) =>
  spawnSync(process.execPath, [vitest, "run", "--root", root], {
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1", ...env },
  });

// fails if: the hook stops undoing what a test file leaves in the process shared with the next file (#819)
test("with the hook, a test file does not find what the file before it left", () => {
  const { status, stdout, stderr } = run({ LEAK_PROOF_WITHOUT_HOOK: "false" });
  assert.equal(status, 0, stdout + stderr);
});

// fails if: the two files stop sharing a process, and the test above passes without the hook doing anything
test("without the hook, the second file finds what the first one left", () => {
  const { status, stdout } = run({ LEAK_PROOF_WITHOUT_HOOK: "true" });
  assert.equal(status, 1);
  assert.match(stdout, /Tests\s+1 failed \| 3 passed/);
});
