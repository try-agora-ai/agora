import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { temporalDir, temporalExecutable } from "../tests/config.ts";
import { prepareTemporal } from "./prepare-temporal.mjs";

const scratch = (t) => {
  const dir = mkdtempSync(join(tmpdir(), "prepare-temporal-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

/** A start that downloads as the SDK does: the binary lands in the download directory, named by the SDK's version. */
const downloading = (calls) => async (executable) => {
  calls.push(executable);
  writeFileSync(join(executable.downloadDir, "temporal-sdk-typescript-1.24.0"), "binary");
};

// fails if: with the cache emptied, the preparation leaves the download to the first test that starts the server (#1139)
test("an empty cache gets the binary, downloaded into the cache directory", async (t) => {
  const dir = scratch(t);
  const calls = [];
  const outcome = await prepareTemporal({
    executable: { downloadDir: dir },
    version: "1.24.0",
    start: downloading(calls),
  });
  assert.equal(outcome, "downloaded");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].downloadDir, dir);
  assert.ok(existsSync(join(dir, "temporal-sdk-typescript-1.24.0")));
});

// fails if: a run with the binary already there starts a server again, which is seconds of every install (#1139)
test("a cache with the binary of this SDK version starts nothing", async (t) => {
  const dir = scratch(t);
  writeFileSync(join(dir, "temporal-sdk-typescript-1.24.0"), "binary");
  const calls = [];
  assert.equal(
    await prepareTemporal({ executable: { downloadDir: dir }, version: "1.24.0", start: downloading(calls) }),
    "present",
  );
  assert.deepEqual(calls, []);
});

// fails if: the binary of another SDK version counts as this one's, and the tests download the right one (#1139)
test("the binary of another SDK version is not this one's", async (t) => {
  const dir = scratch(t);
  writeFileSync(join(dir, "temporal-sdk-typescript-1.23.0"), "binary");
  const calls = [];
  assert.equal(
    await prepareTemporal({ executable: { downloadDir: dir }, version: "1.24.0", start: downloading(calls) }),
    "downloaded",
  );
  assert.equal(calls.length, 1);
});

// fails if: the SDK names the binary otherwise, and the preparation reports success while every test downloads (#1139)
test("a start that leaves no binary where the tests look for it fails", async (t) => {
  const dir = scratch(t);
  await assert.rejects(
    prepareTemporal({ executable: { downloadDir: dir }, version: "1.24.0", start: async () => undefined }),
    /temporal-sdk-typescript-1\.24\.0/,
  );
});

// fails if: the cache goes back to /tmp, which a restart of the machine empties (#1139)
test("the cache directory is the user's cache, not /tmp", () => {
  assert.equal(temporalDir({}, "/home/someone"), "/home/someone/.cache/agora/temporal");
  assert.equal(temporalDir({ XDG_CACHE_HOME: "/var/cache/me" }, "/home/someone"), "/var/cache/me/agora/temporal");
});

// fails if: the SDK's one-day lifetime stays, and a binary restored or kept a day is downloaded again inside a test
test("the tests' executable reads the cache directory and keeps its binary", (t) => {
  const home = scratch(t);
  const executable = temporalExecutable({}, home);
  assert.equal(executable.type, "cached-download");
  assert.equal(executable.downloadDir, join(home, ".cache", "agora", "temporal"));
  assert.equal(executable.ttl, "3650d");
});

// fails if: the SDK, which does not create its download directory, fails every test of a machine where the preparation
// never ran instead of downloading there (#1139, found by bun run verify:changed)
test("the tests' executable exists as a directory before the SDK downloads into it", (t) => {
  const cache = scratch(t);
  const { downloadDir } = temporalExecutable({ XDG_CACHE_HOME: cache }, "/home/someone");
  assert.equal(downloadDir, join(cache, "agora", "temporal"));
  assert.ok(existsSync(downloadDir));
});
