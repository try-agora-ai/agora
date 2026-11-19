import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { temporalDir, temporalDownload, temporalExecutable } from "../tests/config.ts";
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

// fails if: a test that finds no prepared binary downloads it inside its own time instead of saying how to prepare it
// (#1139, the review's first round)
test("a test gets the prepared binary's path, and without it the command that prepares it", (t) => {
  const cache = scratch(t);
  const options = { env: { XDG_CACHE_HOME: cache }, home: "/home/someone", version: "1.24.0" };
  assert.throws(() => temporalExecutable("local", options), /bun run temporal:prepare/);
  assert.throws(() => temporalExecutable("time-skipping", options), /temporal-test-server-sdk-typescript-1\.24\.0/);
  mkdirSync(join(cache, "agora", "temporal"), { recursive: true });
  writeFileSync(join(cache, "agora", "temporal", LOCAL), "binary");
  writeFileSync(join(cache, "agora", "temporal", TIME_SKIPPING), "binary");
  assert.deepEqual(temporalExecutable("local", options), {
    type: "existing-path",
    path: join(cache, "agora", "temporal", LOCAL),
  });
  assert.deepEqual(temporalExecutable("time-skipping", options), {
    type: "existing-path",
    path: join(cache, "agora", "temporal", TIME_SKIPPING),
  });
});

// fails if: the SDK, which does not create its download directory, fails the preparation of an empty cache (#1139)
test("the preparation's download directory exists before the SDK downloads into it", (t) => {
  const cache = scratch(t);
  const download = temporalDownload({ XDG_CACHE_HOME: cache }, "/home/someone");
  assert.deepEqual(download, { type: "cached-download", downloadDir: join(cache, "agora", "temporal") });
  assert.ok(existsSync(download.downloadDir));
});

// fails if: a command that starts Temporal's server in the tests runs without preparing the binaries first, so
// `bun run verify`, `verify:changed` and a single test file would fail on a machine that never prepared them (#1139)
test("every command that starts Temporal's server in the tests prepares its binaries first", () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const scripts = (file) => JSON.parse(readFileSync(join(root, file), "utf8")).scripts;
  const prepared = /^bun run (--cwd \.\.\/\.\. )?temporal:prepare && /;
  assert.match(scripts("apps/run-worker/package.json").test, prepared);
  assert.match(scripts("apps/connectors/package.json").test, prepared);
  assert.match(scripts("package.json")["test:latency-startup"], prepared);
  assert.match(scripts("package.json")["test:e2e"], /&& bun run temporal:prepare && playwright /);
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
