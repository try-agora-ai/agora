import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { temporalDir, temporalExecutable } from "../tests/config.ts";
import { prepareTemporal, temporalServers } from "./prepare-temporal.mjs";

const scratch = (t) => {
  const dir = mkdtempSync(join(tmpdir(), "prepare-temporal-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

const LOCAL = "temporal-sdk-typescript-1.24.0";
const TIME_SKIPPING = "temporal-test-server-sdk-typescript-1.24.0";

/** The servers of one SDK version, each downloading its binary into the directory as the SDK does when started. */
const servers = (calls, { leaves = (binary) => binary } = {}) =>
  [LOCAL, TIME_SKIPPING].map((binary) => ({
    binary,
    start: async (executable) => {
      calls.push(binary);
      writeFileSync(join(executable.downloadDir, leaves(binary)), "binary");
    },
  }));

// fails if: with the cache emptied, the preparation leaves a download to the first test that starts that server: the
// development server's, or the time-skipping one of room-checkpoint.wf.test.ts (#1139)
test("an empty cache gets both binaries, downloaded into the cache directory", async (t) => {
  const dir = scratch(t);
  const calls = [];
  const outcomes = await prepareTemporal({ executable: { downloadDir: dir }, servers: servers(calls) });
  assert.deepEqual(outcomes, [
    { binary: LOCAL, outcome: "downloaded" },
    { binary: TIME_SKIPPING, outcome: "downloaded" },
  ]);
  assert.deepEqual(calls, [LOCAL, TIME_SKIPPING]);
  assert.ok(existsSync(join(dir, LOCAL)) && existsSync(join(dir, TIME_SKIPPING)));
});

// fails if: a run with a binary already there starts its server again, which is seconds of every install (#1139)
test("a binary already in the cache starts nothing; only the missing one is downloaded", async (t) => {
  const dir = scratch(t);
  writeFileSync(join(dir, LOCAL), "binary");
  const calls = [];
  const outcomes = await prepareTemporal({ executable: { downloadDir: dir }, servers: servers(calls) });
  assert.deepEqual(outcomes, [
    { binary: LOCAL, outcome: "present" },
    { binary: TIME_SKIPPING, outcome: "downloaded" },
  ]);
  assert.deepEqual(calls, [TIME_SKIPPING]);
});

// fails if: the binary of another SDK version counts as this one's, and the tests download the right one (#1139)
test("the binary of another SDK version is not this one's", async (t) => {
  const dir = scratch(t);
  writeFileSync(join(dir, "temporal-sdk-typescript-1.23.0"), "binary");
  writeFileSync(join(dir, TIME_SKIPPING), "binary");
  const calls = [];
  await prepareTemporal({ executable: { downloadDir: dir }, servers: servers(calls) });
  assert.deepEqual(calls, [LOCAL]);
});

// fails if: the SDK names a binary otherwise, and the preparation reports success while every test downloads (#1139)
test("a start that leaves no binary where the tests look for it fails", async (t) => {
  const dir = scratch(t);
  await assert.rejects(
    prepareTemporal({
      executable: { downloadDir: dir },
      servers: servers([], { leaves: (binary) => `${binary}-renamed` }),
    }),
    /temporal-sdk-typescript-1\.24\.0 is not there/,
  );
});

// fails if: the preparation names a binary the SDK does not write, or starts the wrong kind of server for it (#1139)
test("each SDK version's binaries come from the server that downloads them, with the cache's executable", async () => {
  const started = [];
  // As the SDK's static methods, they read the class from `this`: a detached call fails as theirs does.
  const environment = (kind) =>
    async function (options) {
      if (this !== fakeClass) throw new TypeError("Cannot read properties of undefined (reading 'create')");
      started.push([kind, options.server.executable]);
      return { teardown: async () => started.push([kind, "teardown"]) };
    };
  const fakeClass = { createLocal: environment("local"), createTimeSkipping: environment("time-skipping") };
  const listed = temporalServers("1.24.0", fakeClass);
  assert.deepEqual(
    listed.map(({ binary }) => binary),
    [LOCAL, TIME_SKIPPING],
  );
  for (const { start } of listed) await start({ downloadDir: "/cache" });
  assert.deepEqual(started, [
    ["local", { downloadDir: "/cache" }],
    ["local", "teardown"],
    ["time-skipping", { downloadDir: "/cache" }],
    ["time-skipping", "teardown"],
  ]);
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

/** The text of the call that starts at `from`, up to its closing parenthesis. */
const callAt = (source, from) => {
  let depth = 0;
  for (let index = source.indexOf("(", from); index < source.length; index++) {
    if (source[index] === "(") depth++;
    if (source[index] === ")" && --depth === 0) return source.slice(from, index + 1);
  }
  return source.slice(from);
};

// fails if: a test starts Temporal's server without the cache's executable, and downloads into /tmp inside its own time
// again: five calls of the run worker's tests were missed by the first version of #1139
test("every start of Temporal's test server reads the binary from the cache", () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "*.ts", "*.mjs"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\n")
    .filter((file) => /^(apps|packages|e2e|experiments|scripts|tests)\//.test(file) && !file.includes("/dist/"));
  const calls = files.flatMap((file) => {
    const source = readFileSync(join(root, file), "utf8");
    return [...source.matchAll(/TestWorkflowEnvironment\.create(Local|TimeSkipping)\(/g)].map((match) => ({
      file,
      call: callAt(source, match.index),
    }));
  });
  assert.ok(calls.length >= 10, `only ${calls.length} starts found: the search is broken`);
  const without = calls.filter(({ call }) => !/\bexecutable\b/.test(call)).map(({ file, call }) => `${file}: ${call}`);
  assert.deepEqual(without, []);
});
